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
createRoot(document.querySelector("main")).render(<Editor albumId="${id}" limited={location.search === "?limited"} selected={location.search === "?limited" ? null : location.search ? "different" : "synthetic"} expires={Date.now()+600000} />);`,
      resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, jsx: "automatic", write: false, define: { "process.env.NODE_ENV": '"production"' }
  }).outputFiles[0].text
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
  try {
    for (const [width, height] of [[1280,720], [1024,768], [768,600]]) {
      const page = await browser.newPage({ viewport: { width, height } })
      page.setDefaultTimeout(4500)
      await page.addInitScript(() => Object.defineProperty(navigator,"clipboard",{ value: { writeText: async v => window.copied = v } }))
      let limited = false
      let items = [], batch = 0, retired = false, videos = 0, retiredVideos = false
      await page.route("**/*", async route => {
        const req = route.request()
        const path = new URL(req.url()).pathname
        if (path === "/") return route.fulfill({contentType:"text/html",body:
          '<!doctype html><html><head><style>'+css+'</style></head><body><div class="screen"><header class="bar" style="height:64px"></header><main class="page middle display-owner"></main></div></body></html>'})
        if (path === "/img/v/synthetic") return route.fulfill({contentType:"image/jpeg",body:photo})
        if (path !== "/api/display-album") return route.abort()
        if (req.method() === "POST") {
          const data = req.postDataJSON()
          if (data.action === "countNamed") return route.fulfill({json:{count:702,revision:"c".repeat(64)}})
          if (data.action === "approveNamed") {
            assert.deepEqual(data,{action:"approveNamed",count:702,revision:"c".repeat(64)})
            batch=702
            return route.fulfill({json:{ok:true,count:batch}})
          }
          if (data.action === "countVideos") return route.fulfill({json:{count:8,revision:"d".repeat(64)}})
          if (data.action === "approveVideos") {
            assert.deepEqual(data,{action:"approveVideos",count:8,revision:"d".repeat(64)})
            videos=8
            return route.fulfill({json:{ok:true,count:videos}})
          }
          if (data.action === "withdrawVideos") {
            assert.equal(data.confirm,true)
            retiredVideos=true;videos=0
            return route.fulfill({json:{ok:true}})
          }
          if (data.action === "withdrawNamed") {
            assert.equal(data.confirm,true)
            retired=true;batch=0
            return route.fulfill({json:{ok:true}})
          }
          assert.equal(data.hash, "synthetic")
          items = [{ ...data, id }]
          return route.fulfill({json:{ id }})
        }
        if (req.method() === "DELETE") {
          assert.equal(req.postDataJSON().id,id)
          items = []
          return route.fulfill({json:{ok:true}})
        }
        if(batch){
          const position=Number(new URL(req.url()).searchParams.get("position")||0)
          return route.fulfill({json:{albumId:id,items:limited?[]:[{id,hash:"synthetic",caption:null,date:null}],batch:true,total:batch,position,
            canVideos:!videos&&!retiredVideos,videoCount:videos,videoBatch:!!videos}})
        }
        return route.fulfill({json:{albumId:id,items,canBatch:!items.length&&!retired}})
      })
      await page.goto("https://example.test/")
      await page.clock.install()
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
      await tap("Count named photos")
      await page.getByText(/Approve all 702 visible photos/).waitFor()
      await fit("count")
      await tap("Cancel")
      assert.equal(batch,0)
      await tap("Count named photos")
      await tap("Approve all")
      await page.getByText("Selection approved.").waitFor()
      assert.equal(videos,0)
      await fit("snapshot")
      await tap("Count named videos")
      await page.getByText(/Approve all 8 eligible videos/).waitFor()
      await fit("video count")
      await tap("Cancel")
      assert.equal(videos,0)
      await tap("Count named videos")
      await tap("Approve videos")
      await page.getByText("Videos approved.").waitFor()
      await fit("approved videos")
      assert.equal(videos,8)
      await tap("Review photos")
      await page.getByText("1 of 702",{exact:true}).waitFor()
      await fit("review photos")
      await page.evaluate(()=>window.copied=null)
      await tap("Copy portrait ID")
      assert.equal(await page.evaluate(()=>window.copied),id)
      assert.equal(await page.getByLabel("Portrait ID").inputValue(),id)
      await tap("Next")
      await page.getByText("2 of 702",{exact:true}).waitFor()
      await tap("Previous")
      await page.getByText("1 of 702",{exact:true}).waitFor()
      await tap("Photos & videos")
      await tap("Withdraw videos")
      await fit("withdraw videos")
      await tap("Yes, withdraw videos")
      await page.getByText(/Videos withdrawn/).waitFor()
      assert.equal(videos,0)
      assert.equal(batch,702)
      await tap("Withdraw selection")
      await fit("withdraw")
      await tap("Cancel")
      assert.equal(batch,702)
      await tap("Withdraw selection")
      await tap("Yes, withdraw selection")
      await page.getByText("Selection withdrawn. The originals are safe.").waitFor()
      await fit("withdrawn")
      assert.equal(batch,0)
      assert.equal(await page.getByRole("button",{name:"Count named photos"}).count(),0)
      await page.clock.fastForward(601000)
      const verify = page.getByRole("link",{name:"Verify owner email"})
      await verify.waitFor()
      assert.equal(await verify.getAttribute("href"),"/gate?display=1")
      assert.equal(await page.getByLabel("Portrait ID").count(),0)
      await fit("expired")
      batch=702
      await page.goto("https://example.test/?missing")
      await page.addScriptTag({ content:js })
      await page.getByText("Photo outside this selection").waitFor()
      assert.equal(await page.getByLabel("Portrait ID").count(),0)
      assert.equal(await page.getByRole("button",{name:"Copy portrait ID"}).count(),0)
      await fit("outside selection")
      limited=true
      items=[]; batch=0; retired=false; retiredVideos=false; videos=0
      await page.goto("https://example.test/?limited")
      await page.addScriptTag({ content:js })
      await tap("Count named photos")
      await tap("Approve all")
      await tap("Count named videos")
      await tap("Approve videos")
      await page.getByText(/702 approved photos and 8 videos/).waitFor()
      await fit("limited")
      assert.equal(await page.locator("img, input, a[href^='/find']").count(),0)
      await page.reload()
      await page.addScriptTag({ content:js })
      await page.getByText(/702 approved photos and 8 videos/).waitFor()
      assert.equal(await page.getByRole("button",{name:"Review photos"}).count(),0)
      await page.close()
      console.log("PASS owner form at",width,height)
    }
  } finally { await browser.close() }
}
check().catch(e => {console.error(e.message); process.exit(1)})
