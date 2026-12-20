import cluster, { Worker } from "cluster"
import { ChildProcess, spawn, spawnSync } from "child_process"
import { EventEmitter, once } from "events"
import { existsSync, statSync } from "fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cityFile, initializeDatabase, scheduleDatabaseUpdates } from "./dbInit"

vi.mock("child_process", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }))
vi.mock("fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("fs")>()
  return { ...fs, existsSync: vi.fn(fs.existsSync) }
})

const day = 24 * 3600 * 1000
const downloaded = statSync(cityFile).mtimeMs

let getdb: EventEmitter

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv("LICENSE_KEY", "secret")
  vi.stubEnv("RUN_INTERVAL", undefined)
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.mocked(spawn).mockImplementation(() => {
    getdb = new EventEmitter()
    return getdb as ChildProcess
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.mocked(spawn).mockReset()
})

describe("initializeDatabase", () => {
  it("throws when the download fails", () => {
    vi.mocked(existsSync).mockReturnValueOnce(false)
    vi.mocked(spawnSync).mockReturnValueOnce({ status: 1 } as ReturnType<
      typeof spawnSync
    >)
    expect(() => initializeDatabase()).toThrow(/download/)
  })
})

describe("scheduleDatabaseUpdates", () => {
  it("updates a day after the last download", () => {
    vi.setSystemTime(downloaded + day - 1000)
    scheduleDatabaseUpdates()
    vi.advanceTimersByTime(999)
    expect(spawn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(spawn).toHaveBeenCalledOnce()
  })

  it("updates at startup if the last download is older", () => {
    vi.setSystemTime(downloaded + 2 * day)
    scheduleDatabaseUpdates()
    vi.advanceTimersByTime(0)
    expect(spawn).toHaveBeenCalledOnce()
  })

  it("keeps updating daily", () => {
    vi.setSystemTime(downloaded + day)
    scheduleDatabaseUpdates()
    vi.advanceTimersByTime(2 * day)
    expect(spawn).toHaveBeenCalledTimes(3)
  })

  describe("when an update runs", () => {
    let worker: { send: ReturnType<typeof vi.fn> }

    beforeEach(() => {
      worker = { send: vi.fn() }
      cluster.workers![1] = worker as unknown as Worker
      vi.setSystemTime(downloaded)
      scheduleDatabaseUpdates()
      vi.advanceTimersByTime(day)
    })

    afterEach(() => {
      delete cluster.workers![1]
    })

    it("lets getdb write to the log", () => {
      expect(spawn).toHaveBeenCalledWith("./getdb", { stdio: "inherit" })
    })

    it("reloads workers once it succeeds", () => {
      getdb.emit("close", 0)
      expect(worker.send.mock.lastCall?.[0]).toBe("reload")
    })

    it("logs instead of reloading if it fails", () => {
      getdb.emit("close", 1)
      expect(worker.send).not.toHaveBeenCalled()
      expect(console.error).toHaveBeenCalled()
    })

    it("logs if getdb can't be spawned", () => {
      getdb.emit("error", new Error("spawn ./getdb ENOENT"))
      expect(console.error).toHaveBeenCalled()
    })

    it("survives a worker that has just died", async () => {
      delete cluster.workers![1]
      cluster.setupPrimary({ exec: "/dev/null", execArgv: [] })
      const dying = cluster.fork()
      const errored = vi.fn()
      dying.on("error", errored)
      await once(dying, "online")
      dying.process.kill("SIGKILL")
      // Block so it's gone before the primary gets to notice
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
      getdb.emit("close", 0)
      await new Promise((resolve) => dying.on("exit", resolve))
      expect(errored).not.toHaveBeenCalled()
    })
  })
})
