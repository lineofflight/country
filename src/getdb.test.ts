import { execFileSync, spawnSync } from "child_process"
import { randomBytes } from "crypto"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs"
import { tmpdir } from "os"
import { join, resolve } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const getdb = resolve("getdb")
const editions = ["GeoLite2-City", "GeoLite2-ASN"]
const built = new Date("2020-01-01")

describe("getdb", () => {
  let dir: string
  let fresh: Record<string, string>

  const installed = (edition: string) => join(dir, "data", `${edition}.mmdb`)
  const archive = (edition: string) => join(dir, `${edition}.tar.gz`)

  // Runs getdb against a stand-in for curl
  function run(curl: string) {
    writeFileSync(join(dir, "bin", "curl"), `#!/bin/sh\n${curl}\n`, {
      mode: 0o755,
    })
    return spawnSync(getdb, {
      cwd: dir,
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
    })
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "getdb-"))
    mkdirSync(join(dir, "bin"))
    mkdirSync(join(dir, "data"))
    fresh = {}
    for (const edition of editions) {
      writeFileSync(installed(edition), "old")
      // Random, so it doesn't compress and a cut archive holds part of it
      fresh[edition] = randomBytes(100_000).toString("hex")
      const build = `${edition}_20261218`
      mkdirSync(join(dir, build))
      writeFileSync(join(dir, build, `${edition}.mmdb`), fresh[edition])
      utimesSync(join(dir, build, `${edition}.mmdb`), built, built)
      execFileSync("tar", ["-czf", archive(edition), build], { cwd: dir })
    }
  })

  afterEach(() => {
    rmSync(dir, { recursive: true })
  })

  describe("when downloads succeed", () => {
    beforeEach(() => {
      const { status } = run(
        `case "$*" in *City*) cat ${archive("GeoLite2-City")};; *) cat ${archive("GeoLite2-ASN")};; esac`,
      )
      expect(status).toBe(0)
    })

    it("installs the databases", () => {
      for (const edition of editions) {
        expect(readFileSync(installed(edition), "utf8")).toBe(fresh[edition])
      }
    })

    it("stamps them with the download time", () => {
      for (const edition of editions) {
        const age = Date.now() - statSync(installed(edition)).mtimeMs
        expect(age).toBeLessThan(60_000)
      }
    })
  })

  describe("when a download is cut short", () => {
    beforeEach(() => {
      const { status } = run(
        `case "$*" in *City*) cat ${archive("GeoLite2-City")};; *) head -c 50000 ${archive("GeoLite2-ASN")}; exit 18;; esac`,
      )
      expect(status).not.toBe(0)
    })

    it("keeps the installed databases", () => {
      for (const edition of editions) {
        expect(readFileSync(installed(edition), "utf8")).toBe("old")
      }
    })
  })

  describe("when a download is refused", () => {
    it("fails", () => {
      const { status } = run("exit 22")
      expect(status).not.toBe(0)
    })
  })
})
