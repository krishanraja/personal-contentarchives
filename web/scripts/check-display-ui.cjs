// Run from web/ with CHROME_PATH set to a local Chromium executable.
// All navigation and data stay in memory. No account or media is read.
const { chromium } = require("@playwright/test")
const { buildSync } = require("esbuild")
const { readFileSync } = require("node:fs")
const sharp = require("sharp")
const assert = require("node:assert/strict")
async function check() {
  const id = "e2a4334b-69bc-4615-a87f-3e3310b41234"
  const photo = await sharp({ create: { width: 400, height: 640, channels: 3, background: "#acb5a4" } }).jpeg().toBuffer()
  const css = readFileSync("app/globals.css", "utf8")
  const js = buildSync({
    stdin: { contents: `import { createRoot } from "react-dom/client";
import Editor from "./app/display/AlbumEditor";
createRoot(document.querySelector("main")).render(<Editor albumId="${id}" selected="synthetic" expires={Date.now()+600000} />);`,
      resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, jsx: "automatic", write: false, define: { "process.env.NODE_ENV": '"production"' }
  }).outputFiles[0].text
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
  try {
    for (const [width, height] of [[1280,720], [1024,768], [768,600]]) {
      const page = await browser.newPage({ viewport: { width, height } })
      page.setDefaultTimeout(4500)
      await page.addInitScript(() => Object.defineProperty(navigator,"clipboard",{ value: { writeText: async v => window.copied = v } }))
      let items = []
      await page.route("**/*", async route => {
        const req = route.request()
        const path = new URL(req.url()).pathname
        if (path === "/") return route.fulfill({contentType:"text/html",body:
          '<!doctype html><html><head><style>'+css+'</style></head><body><div class="screen"><header class="bar" style="height:64px"></header><main class="page middle display-owner"></main></div></body></html>'})
        if (path === "/img/v/synthetic") return route.fulfill({contentType:"image/jpeg",body:photo})
        if (path !== "/api/display-album") return route.abort()
        if (req.method() === "POST") {
          const data = req.postDataJSON()
          assert.equal(data.hash, "synthetic")
          items = [{ ...data, id }]
          return route.fulfill({json:{ id }})
        }
        if (req.method() === "DELETE") {
          assert.equal(req.postDataJSON().id,id)
          items = []
          return route.fulfill({json:{ok:true}})
        }
        return route.fulfill({json:{albumId:id,items}})
      })
      await page.goto("https://example.test/")
      await page.addScriptTag({ content:js })
      const tap = name => page.getByRole("button",{name, exact:true}).click()
      const fit = async state => {
        const spill = await page.evaluate(() => Math.max(document.documentElement.scrollHeight - innerHeight,
          ...Array.from(document.querySelectorAll("input,button,a,img")).map(el=>el.getBoundingClientRect().bottom-innerHeight)))
        assert.ok(spill <= 1, width + " " + state + " spilled by " + spill)
      }
      await page.getByLabel("Caption (optional)").fill("A picnic")
      await fit("select")
      await tap("Approve for display")
      await page.getByText("Approved for display.").waitFor()
      await fit("approved")
      await tap("Copy portrait ID")
      await page.getByText("Portrait ID copied.").waitFor()
      assert.equal(await page.evaluate(()=>window.copied),id)
      await tap("Remove from display")
      await fit("remove")
      await tap("Cancel")
      assert.equal(items.length,1)
      await tap("Remove from display")
      await tap("Yes, remove it")
      await page.getByText("No approved pictures yet").waitFor()
      assert.equal(items.length,0)
      await fit("empty")
      await page.close()
      console.log("PASS owner form at",width,height)
    }
  } finally { await browser.close() }
}
check().catch(e => {console.error(e.message); process.exit(1)})
