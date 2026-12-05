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
    return json({ signedURL:"/object/sign/study-files/"+resource+"?token=fixture" });
  }
  if (url.pathname.startsWith("/storage/v1/object/sign/") && method === "GET") {
    const file = files.find(f=>f.object_key===resource);
    return route.fulfill({ headers:{ ...headers, "Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(file.original_name) }, body:"download fixture" });
  }
  if (!owner) return json({ code:"42501" },403);
  if (resource === "file_categories") {
    categories.push({id:String(categories.length+1),name:req.postDataJSON().name});
    return json({},201);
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
  if (url.pathname.startsWith("/storage/v1/object/study-files/")) {
    uploadCount++;
    assert.match(req.headers()["content-type"],/^multipart\/form-data; boundary=/);
    objects.add(resource);
    if (!failedOnce) { failedOnce=true; return json({code:"interrupted"},503); }
    return json({});
  }
  throw Error("Unexpected request " + method + " " + url);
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
  await upload.getByRole("button",{name:"上传并公开"}).click();
  await desktop.getByText("请选择大小介于 1 字节和 25 MB 之间的文件。").waitFor();
  assert.equal(uploadCount,0);
  await upload.getByLabel("文件",{exact:true}).setInputFiles({ name:"糖尿病笔记.pdf", mimeType:"application/pdf", buffer:Buffer.from("%PDF-1.4\n%%EOF") });
  await upload.getByLabel("分类",{exact:true}).selectOption("1");
  await upload.getByRole("button",{name:"上传并公开"}).click();
  await desktop.getByText(/已保留所选文件/).waitFor();
  assert.equal(await upload.getByLabel("分类",{exact:true}).inputValue(),"1");
  assert.match(await upload.getByLabel("文件",{exact:true}).inputValue(),/糖尿病笔记\.pdf$/);
  await upload.getByRole("button",{name:"上传并公开"}).click();
  await desktop.getByRole("link",{name:"糖尿病笔记.pdf"}).waitFor();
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
  await mobile.getByRole("link",{name:"糖尿病笔记.pdf"}).waitFor();
  const [download] = await Promise.all([mobile.waitForEvent("download"),mobile.getByRole("link",{name:"糖尿病笔记.pdf"}).click()]);
  assert.equal(download.suggestedFilename(),"糖尿病笔记.pdf");
  await mobile.locator("#upload").click();
  await mobile.getByLabel("管理员邮箱").fill("guest@example.invalid");
  await mobile.getByLabel("密码",{exact:true}).fill("test-sign-in");
  await mobile.getByRole("button",{name:"登录",exact:true}).click();
  await mobile.getByText(/登录失败/).waitFor();
  await mobile.getByLabel("管理员邮箱").fill("owner@example.invalid");
  await mobile.getByLabel("密码",{exact:true}).fill("test-sign-in");
  await mobile.getByRole("button",{name:"登录",exact:true}).click();
  const mobileUpload=mobile.locator("#upload-form");
  await mobileUpload.getByLabel("文件",{exact:true}).setInputFiles({ name:"妇科学笔记.docx", mimeType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer:Buffer.from("PK") });
  await mobileUpload.getByLabel("分类",{exact:true}).selectOption("2");
  await mobileUpload.getByRole("button",{name:"上传并公开"}).click();
  await mobile.getByRole("link",{name:"妇科学笔记.docx"}).waitFor();
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if (process.env.LIBRARY_SCREENSHOT) {
    await desktop.reload();
    await desktop.getByRole("link",{name:"妇科学笔记.docx"}).waitFor();
    await desktop.screenshot({path:process.env.LIBRARY_SCREENSHOT});
    await mobile.screenshot({path:process.env.LIBRARY_SCREENSHOT.replace(/\.png$/, "-mobile.png")});
  }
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
    console.log("PASS desktop/mobile file library, public download, owner sign-in, retry, limits, categories and old links.");
  } finally { await browser.close(); server.close(); }
})().catch(e=>{ console.error(e); server.close(); process.exitCode=1; });
