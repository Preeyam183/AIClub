"""Chunked upload page (pod-only helper). The RunPod HTTP proxy caps a request at
~100 MB, so the browser slices the file into 32 MB parts; the server appends them
and reports the final size and MD5 for verification. Files land in /workspace/inbox."""
import hashlib
import http.server
import os
import re
from urllib.parse import parse_qs, urlparse

INBOX = "/workspace/inbox"
PAGE = b"""<!doctype html><html><body style="font-family:sans-serif;max-width:640px;margin:40px auto">
<h2>RentCheck video upload</h2><p>Pick the original video (4K is fine). Keep this tab open until it says Done.</p>
<input type=file id=f><button id=go>Upload</button><pre id=log></pre>
<script>
const CH=32*1024*1024, log=t=>document.getElementById('log').textContent=t;
document.getElementById('go').onclick=async()=>{
 const f=document.getElementById('f').files[0]; if(!f){log('Choose a file first');return;}
 const name=encodeURIComponent(f.name.replace(/[^A-Za-z0-9._-]/g,'_'));
 for(let i=0,off=0;off<f.size;i++,off+=CH){
  for(let tries=0;;tries++){
   try{const r=await fetch(`/up?name=${name}&part=${i}`,{method:'POST',body:f.slice(off,off+CH)});
       if(r.ok)break; throw new Error(r.status);}catch(e){if(tries>4){log('Failed: '+e);return;}}
  }
  log(`Uploading ${f.name}: ${Math.min(100,Math.round((off+CH)/f.size*100))}%`);
 }
 const r=await fetch(`/done?name=${name}&size=${f.size}`,{method:'POST'}); log(await r.text());
};
</script></body></html>"""


class H(http.server.BaseHTTPRequestHandler):
    def reply(self, code, body, ctype="text/plain"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200, PAGE, "text/html")

    def do_POST(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        name = re.sub(r"[^A-Za-z0-9._-]", "_", q.get("name", "upload.bin"))
        path = os.path.join(INBOX, name)
        os.makedirs(INBOX, exist_ok=True)
        if u.path == "/up":
            data = self.rfile.read(int(self.headers["Content-Length"]))
            part = int(q["part"])
            with open(path + ".part%05d" % part, "wb") as f:
                f.write(data)
            self.reply(200, b"ok")
        elif u.path == "/done":
            parts = sorted(p for p in os.listdir(INBOX) if p.startswith(name + ".part"))
            md5 = hashlib.md5()
            with open(path, "wb") as out:
                for p in parts:
                    with open(os.path.join(INBOX, p), "rb") as f:
                        chunk = f.read()
                    out.write(chunk)
                    md5.update(chunk)
                    os.remove(os.path.join(INBOX, p))
            size = os.path.getsize(path)
            ok = str(size) == q.get("size")
            self.reply(200 if ok else 500, (f"{'Done' if ok else 'SIZE MISMATCH'}: {name} {size} bytes, md5 {md5.hexdigest()}").encode())
        else:
            self.reply(404, b"no")


http.server.ThreadingHTTPServer(("0.0.0.0", 8888), H).serve_forever()
