import cluster from "cluster"
import { spawn, spawnSync } from "child_process"
import { existsSync, statSync } from "fs"

export const cityFile = "./data/GeoLite2-City.mmdb"
export const asnFile = "./data/GeoLite2-ASN.mmdb"

const day = 24 * 3600 * 1000

export function initializeDatabase(): void {
  if (!existsSync(cityFile) || !existsSync(asnFile)) {
    if (process.env.LICENSE_KEY === undefined) {
      throw new Error(
        "Set license credentials to download GeoIP data from MaxMind",
      )
    }
    console.log("Creating database")
    if (spawnSync("./getdb", { stdio: "inherit" }).status !== 0) {
      throw new Error("Failed to download GeoIP data from MaxMind")
    }
  }
}

export function scheduleDatabaseUpdates(): void {
  if (process.env.LICENSE_KEY && process.env.RUN_INTERVAL !== "false") {
    // Data on a volume outlives the process, so count from the last download
    // rather than from startup
    const age = Date.now() - statSync(cityFile).mtimeMs
    setTimeout(
      () => {
        updateDatabase()
        setInterval(updateDatabase, day)
      },
      Math.max(0, day - age),
    )
  }
}

function updateDatabase(): void {
  console.log("Updating database")
  const child = spawn("./getdb", { stdio: "inherit" })
  child.on("error", (err) => console.error("Database update failed", err))
  child.on("close", (code) => {
    if (code !== 0) {
      console.error(`Database update failed with code ${code}`)
      return
    }
    for (const id in cluster.workers) {
      // The callback keeps a worker that has just died from crashing the
      // primary. Its replacement reads the new files anyway.
      cluster.workers[id]?.send("reload", () => {})
    }
  })
}
