# Renders sample 360 panoramas from the demo GLB apartments. Run: python3 -m http.server 4300 (repo root), then python3 tools/render_360_from_models.py
import asyncio, base64, json, os, sys
from playwright.async_api import async_playwright
ids = ['maple-loft','college-avenue','river-house','george-studio','garden-flat','park-apartment']
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-gl=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page()
        pg.on("pageerror", lambda e: print("ERR", e)); pg.on("console", lambda m: print("C", m.text[:300]))
        await pg.goto("http://localhost:4300/tools/pano.html"); await pg.wait_for_function("window.ready")
        for i in (sys.argv[1:] or ids):
            rooms = await pg.evaluate(f"window.renderTour('/public/tours/{i}.glb')")
            d = f"/home/claude/full/public/tours/360/{i}"; os.makedirs(d, exist_ok=True)
            meta = []
            for r in rooms:
                open(f"{d}/{r['id']}.jpg","wb").write(base64.b64decode(r['image'].split(',')[1]))
                meta.append({k:v for k,v in r.items() if k!='image'})
            json.dump(meta, open(f"/tmp/rooms-{i}.json","w"))
            print(i, [(m['id'], m['width'], m['length']) for m in meta])
        await b.close()
asyncio.run(main())
