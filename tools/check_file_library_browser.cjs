const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".json":"application/json", ".svg":"image/svg+xml" };
const apiHost = "https://filesfixture.supabase.co";
const server = http.createServer((req,res) => {
  const pagePath = new URL(req.url, "http://localhost").pathname.replace(/^\/medical-notes\//,"");
  if (pagePath === "file-library/config.js") {
    res.setHeader("Content-Type", mime[".js"]);
    return res.end('export const projectUrl = "' + apiHost + '";export const publishableKey = "sb_publishable_mock";');
  }
  const name = path.resolve("dist",pagePath || "index.html");
  if (!name.startsWith(path.resolve("dist")+path.sep) || !fs.existsSync(name)) return res.writeHead(404).end();
  res.setHeader("Content-Type", mime[path.extname(name)] || "application/octet-stream");
  fs.createReadStream(name).pipe(res);
});
const categories = ["内科学","妇科学","儿科学","其他"].map((name,index)=>({ id:String(index+1),name }));
const files = [], objects = new Set();
let failedOnce = false, uploadCount = 0;
const previews = new Set();
const fixtureImage = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==","base64");
async function mock(route) {
  const req = route.request(), url = new URL(req.url());
  const resource = url.pathname.split("/").at(-1), method = req.method();
  const headers = { "access-control-allow-origin":"*", "access-control-allow-headers":"*" };
  const owner = req.headers().authorization === "Bearer fixture-owner";
  const json = (value,status=200) => route.fulfill({ status, headers, json:value });
  if (resource === "token") {
    const email = req.postDataJSON().email;
    return json({access_token:email.startsWith("owner") ? "fixture-owner" : "fixture-guest",refresh_token:"test",expires_in:3600});
  }
  if (resource === "is_file_admin") return json(owner);
  if (resource === "logout") return json({});
  const offset = Number(url.searchParams.get("offset") || 0);
  if (resource === "file_categories" && method === "GET") return json(categories.slice(offset));
  if (resource === "study_files" && method === "GET") return json(files.slice(offset));
  if (url.pathname.startsWith("/storage/v1/object/sign/") && method === "POST") {
    if (url.pathname.includes("/study-files/") && !owner) return json({},403);
    return json({ signedURL:url.pathname.slice("/storage/v1".length)+"?token=fixture" });
  }
  if (url.pathname.startsWith("/storage/v1/object/sign/") && method === "GET") {
    if (url.pathname.includes("/study-previews/")) return route.fulfill({ headers:{...headers,"content-type":"image/png"},body:fixtureImage });
    const file = files.find(f=>f.object_key===resource);
    return route.fulfill({ headers:{ ...headers, "Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(file.original_name) }, body:"download fixture" });
  }
  if (!owner) return json({ code:"42501" },403);
  if (resource === "file_categories") {
    categories.push({id:String(categories.length+1),name:req.postDataJSON().name});
    return json([categories.at(-1)],201);
  }
  if (url.pathname.startsWith("/storage/v1/object/") && method === "DELETE") {
    const collection = resource === "study-previews" ? previews : objects;
    for (const key of req.postDataJSON().prefixes) collection.delete(key);
    return json([]);
  }
  if (resource === "study_files" && method === "DELETE") {
    const index = files.findIndex(f=>f.object_key===url.searchParams.get("object_key").slice(3));
    if (index >= 0) files.splice(index,1);
    return json({});
  }
  if (resource === "study_files") {
    files.find(f=>f.object_key===url.searchParams.get("object_key").slice(3)).category_id = req.postDataJSON().category_id;
    return json({});
  }
  if (resource === "publish_study_file") {
    const { p_key, p_name, p_category } = req.postDataJSON();
    if (!objects.has(p_key)) return json({code:"P0002"},404);
    if (!files.some(file=>file.object_key===p_key)) files.push({object_key:p_key, original_name:p_name, category_id:p_category, uploaded_at:new Date().toISOString()});
    return json(null);
  }
  if (resource === "publish_study_preview") {
    const {p_key,p_count}=req.postDataJSON();
    for(let i=1;i<=p_count;i++) assert(previews.has(p_key+"/"+i+".webp"));
    files.find(file=>file.object_key===p_key).preview_count=p_count;
    return json(null);
  }
  if (url.pathname.startsWith("/storage/v1/object/study-previews/")) {
    assert.equal(req.headers()["x-upsert"],"true");
    previews.add(url.pathname.split("/").slice(-2).join("/"));
    return json({});
  }
  if (url.pathname.startsWith("/storage/v1/object/study-files/")) {
    uploadCount++;
    assert.match(req.headers()["content-type"],/^multipart\/form-data; boundary=/);
    objects.add(resource);
    if (!failedOnce) { failedOnce=true; return json({code:"interrupted"},503); }
    return json({});
  }
  throw Error("Unexpected request " + method + " " + url);
}
function smallPdf() {
  const stream = "0 0 1 rg 25 30 160 50 re f\n";
  const contents = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >>",
    "<< /Length "+stream.length+" >>\nstream\n"+stream+"endstream"
  ];
  let content="%PDF-1.4\n";
  const offsets=contents.map((source,index)=>{
    const offset=content.length;
    content+=(index+1)+" 0 obj\n"+source+"\nendobj\n";
    return offset;
  });
  const xref=content.length;
  content+="xref\n0 5\n0000000000 65535 f \n"+offsets.map(offset=>String(offset).padStart(10,"0")+" 00000 n \n").join("");
  content+="trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
  return Buffer.from(content);
}

async function check(browser,url) {
  const desktop = await browser.newPage({ viewport:{width:1280,height:800} });
  desktop.setDefaultTimeout(8000);
  await desktop.route(apiHost+"/**",mock);
  const errorLog=[];
  desktop.on("pageerror",error=>errorLog.push(error.message));
  await desktop.goto(url);
  await desktop.getByText("这个分类还没有文件。").waitFor();
  assert.equal(await desktop.locator("#categories button").count(),5);
  await desktop.getByRole("button",{name:"上传文件",exact:true}).click();
  await desktop.getByLabel("管理员邮箱").fill("owner@example.invalid");
  await desktop.getByLabel("密码",{exact:true}).fill("test-sign-in");
  await desktop.getByRole("button",{name:"登录",exact:true}).click();
  const upload=desktop.locator("#upload-form");
  await upload.getByLabel("文件",{exact:true}).setInputFiles({ name:"太大.pdf", mimeType:"application/pdf", buffer:Buffer.alloc(25000001) });
  await upload.getByRole("button",{name:"确认上传"}).click();
  await desktop.getByText("请选择大小介于 1 字节和 25 MB 之间的文件。").waitFor();
  assert.equal(uploadCount,0);
  await upload.getByLabel("文件",{exact:true}).setInputFiles({ name:"糖尿病笔记.txt", mimeType:"text/plain", buffer:Buffer.from(("测试预览\n").repeat(41)) });
  await upload.getByLabel("分类",{exact:true}).selectOption("1");
  await upload.getByRole("button",{name:"确认上传"}).click();
  await desktop.getByText(/所选文件和分类已保留/).waitFor();
  assert.equal(await upload.getByLabel("分类",{exact:true}).inputValue(),"1");
  assert.match(await upload.getByLabel("文件",{exact:true}).inputValue(),/糖尿病笔记\.txt$/);
  await upload.getByRole("button",{name:"确认上传"}).click();
  await desktop.getByText("糖尿病笔记.txt",{exact:true}).waitFor();
  const [download] = await Promise.all([desktop.waitForEvent("download"),desktop.getByRole("button",{name:"下载原件"}).click()]);
  assert.equal(download.suggestedFilename(),"糖尿病笔记.txt");
  assert.equal(uploadCount,1);
  await desktop.getByRole("button",{name:"新建分类"}).click();
  await desktop.getByLabel("分类名称").fill("复习");
  await desktop.getByRole("button",{name:"创建分类"}).click();
  await desktop.getByRole("heading",{name:"复习",exact:true}).waitFor();
  await desktop.getByRole("button",{name:"内科学",exact:true}).click();
  await desktop.getByRole("button",{name:"改分类"}).click();
  await desktop.locator("#move-form").getByLabel("分类").selectOption({label:"复习"});
  await desktop.getByRole("button",{name:"保存分类"}).click();
  await desktop.getByText("这个分类还没有文件。").waitFor();

  const mobile = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  mobile.setDefaultTimeout(8000);
  await mobile.route(apiHost+"/**",mock);
  mobile.on("pageerror",error=>errorLog.push(error.message));
  await mobile.goto(url);
  assert.equal(await mobile.locator("#new-category").isVisible(),false);
  assert.equal(await mobile.getByRole("button",{name:"改分类"}).count(),0);
  await mobile.getByText("糖尿病笔记.txt",{exact:true}).waitFor();
  assert.equal(await mobile.getByRole("button",{name:"下载原件"}).count(),0);
  await mobile.getByRole("link",{name:"打开",exact:true}).click();
  assert.match(mobile.url(),/#view\//);
  const firstPage = mobile.getByAltText("糖尿病笔记.txt，第 1 页");
  await firstPage.waitFor();
  assert.match(await firstPage.getAttribute("src"),/\/study-previews\//);
  await mobile.getByAltText("糖尿病笔记.txt，第 2 页").waitFor();
  await mobile.locator("#close-preview").click();
  await mobile.locator("#upload").click();
  await mobile.getByLabel("管理员邮箱").fill("guest@example.invalid");
  await mobile.getByLabel("密码",{exact:true}).fill("test-sign-in");
  await mobile.getByRole("button",{name:"登录",exact:true}).click();
  await mobile.getByText(/登录失败/).waitFor();
  await mobile.getByLabel("管理员邮箱").fill("owner@example.invalid");
  await mobile.getByLabel("密码",{exact:true}).fill("test-sign-in");
  await mobile.getByRole("button",{name:"登录",exact:true}).click();
  const mobileUpload=mobile.locator("#upload-form");
  await mobileUpload.getByLabel("文件",{exact:true}).setInputFiles({ name:"妇科学笔记.docx", mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer:Buffer.from("UEsDBBQAAAAIALhail37dM31jgAAAKoAAAARAAAAd29yZC9kb2N1bWVudC54bWyzKbdKyU8uzU3NK1GoyM3JK7Yqt1XKKCkpsNLXL07OSM1NLNbLL0jNA8ql5RflJpYAuUXp+uX5RSkFRfnJqcXFmXnpuTn6RgYGZvq5iZl5SnY25VZJ+SmVILoARBSBiBK7Z1u7X6yf+nTOiue79j9du+zJzgXP10x5sW6DjT5IFkQWgckCMAkxQR/hOjsAUEsDBBQAAAAIALhail10JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPACVuq2EbkUuxxvT8o1sDHa//FZrk73SFzcnPVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvUoZpqSx2OVordLa/ZBF+rRJZVsXkZJ1atMEZrNErW4eLbH8r8TShz8unhwUSeZYOCpjpcKCXTUnHEJHt0uQ6uIbXQBj26jCgn41+80HVG0zc/tcUUNDEb3ztbfhWHxn/ugOfbmgdQSwMEFAAAAAgAuFqKXWF7L0OJAAAA8gAAAAsAAABfcmVscy8ucmVsc43POw4CIRAG4KsQDrCzWlgYoLLZ1ngBAsMjLo8MGPX2UlisxsJy5p98f0accdU9ltxCrI090pqb5KH3egRoJmDSbSoV80hcoaT7GMlD1eaqPcJ+ng9AW4MrsTXZYiWnxe44uzwr/mMX56LBUzG3hLn/qPi6GLImj13yeyEL9r2eBstBCfh4Ub0AUEsBAhQAFAAAAAgAuFqKXft0zfWOAAAAqgAAABEAAAAAAAAAAAAAAIABAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsBAhQAFAAAAAgAuFqKXXQknFO7AAAAPgEAABMAAAAAAAAAAAAAAIABvQAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAACAC4WopdYXsvQ4kAAADyAAAACwAAAAAAAAAAAAAAgAGpAQAAX3JlbHMvLnJlbHNQSwUGAAAAAAMAAwC5AAAAWwIAAAAA","base64") });
  await mobileUpload.getByRole("button",{name:"新建分类",exact:true}).click();
  await mobile.getByLabel("分类名称").fill("课件");
  await mobile.getByRole("button",{name:"创建分类"}).click();
  await mobile.getByText("新分类已选中，可以继续上传。").waitFor();
  assert.match(await mobileUpload.getByLabel("文件",{exact:true}).inputValue(),/妇科学笔记\.docx$/);
  assert.equal(await mobileUpload.getByLabel("分类",{exact:true}).inputValue(),categories.at(-1).id);
  await mobileUpload.getByRole("button",{name:"确认上传"}).click();
  await mobile.getByText("妇科学笔记.docx",{exact:true}).waitFor({timeout:25000});
  assert.equal(files.find(f=>f.original_name==="妇科学笔记.docx").preview_count,1);
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if (process.env.LIBRARY_SCREENSHOT) {
    await desktop.reload();
    await desktop.getByText("妇科学笔记.docx",{exact:true}).waitFor();
    await desktop.screenshot({path:process.env.LIBRARY_SCREENSHOT});
    await mobile.screenshot({path:process.env.LIBRARY_SCREENSHOT.replace(/\.png$/, "-mobile.png")});
  }
  await mobile.getByRole("button",{name:"删除",exact:true}).click();
  await mobile.getByRole("button",{name:"确认删除",exact:true}).click();
  await mobile.getByText("文件已删除。").waitFor();
  assert(!files.some(f=>f.original_name==="妇科学笔记.docx"));
  assert(![...objects].some(key=>key.endsWith(".docx")));
  assert(![...previews].some(key=>key.includes(".docx/")));
  assert.deepEqual(errorLog,[]);
  await desktop.goto(url+"#read");
  await desktop.waitForURL("**/workbench.html#read");
  await desktop.locator(".chapter").waitFor();
  await desktop.goto(url+"#note/heart-chambers");
  await desktop.waitForURL("**/library.html#note/heart-chambers");
  await desktop.locator("main article").waitFor();
  await desktop.close();
  await mobile.close();
}
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const browser=await chromium.launch({executablePath:process.env.LAB_BROWSER||undefined});
  try {
    await check(browser,"http://127.0.0.1:"+server.address().port+"/medical-notes/");
    console.log("PASS desktop/mobile file library, visitor image preview, owner-only download, owner sign-in, retry, limits, categories and old links.");
  } finally { await browser.close(); server.close(); }
})().catch(e=>{ console.error(e); server.close(); process.exitCode=1; });
