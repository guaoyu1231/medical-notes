import { projectUrl, publishableKey } from "./config.js";

export const configured = /^https:\/\/[a-z0-9]+\.supabase\.co$/.test(projectUrl) &&
  /^sb_publishable_[a-zA-Z0-9_-]+$/.test(publishableKey);
const sessionKey = "medical-notes.file-library." + projectUrl;
let session;
try {
  session = JSON.parse(sessionStorage.getItem(sessionKey));
} catch {
  session = null;
}

function saveSession(value) {
  session = value;
  try {
    if (value) sessionStorage.setItem(sessionKey, JSON.stringify(value));
    else sessionStorage.removeItem(sessionKey);
  } catch {
    // An in-memory session still works with browser storage disabled.
  }
}

async function send(path, { token, method = "GET", data, body, extraHeaders } = {}) {
  const headers = { apikey: publishableKey, ...extraHeaders };
  if (token) headers.Authorization = "Bearer " + token;
  if (data !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(data);
  }
  const response = await fetch(projectUrl + path, { headers, method, body, cache: "no-store" });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = Error("Request failed");
    error.status = response.status;
    error.code = result?.code;
    throw error;
  }
  return result;
}

function sessionFrom(result) {
  return {
    token: result.access_token,
    refresh: result.refresh_token,
    expires: Date.now() + result.expires_in * 1000
  };
}

let refreshing;
async function ownerToken() {
  if (!session || session.expires > Date.now() + 30000) return session?.token;
  refreshing ??= send("/auth/v1/token?grant_type=refresh_token", {
    method: "POST", data: { refresh_token: session.refresh }
  }).then(result => {
    saveSession(sessionFrom(result));
    return session.token;
  }).catch(error => {
    if ([400, 401, 403].includes(error.status)) {
      saveSession(null);
      return null;
    }
    throw error;
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}

async function ownerRequest(path, options) {
  const token = await ownerToken();
  if (!token) throw Object.assign(Error("Sign in required"), { status: 401 });
  return send(path, { ...options, token });
}

export async function isAdmin() {
  const token = await ownerToken();
  return Boolean(token && await send("/rest/v1/rpc/is_file_admin", { method:"POST", data:{}, token }));
}

export async function login(email, password) {
  const result = await send("/auth/v1/token?grant_type=password", {
    method: "POST", data: { email, password }
  });
  saveSession(sessionFrom(result));
  if (!await isAdmin()) {
    await logout();
    throw Object.assign(Error("Owner only"), { status:403 });
  }
}

export async function logout() {
  const token = session?.token;
  saveSession(null);
  if (token) await send("/auth/v1/logout?scope=local", { method:"POST", token }).catch(() => {});
}

async function rows(path) {
  const all = [];
  // Advance by the server's returned count because projects can cap a response below limit.
  for (;;) {
    const page = await send("/rest/v1/" + path + "&limit=200&offset=" + all.length);
    if (!page.length) return all;
    all.push(...page);
  }
}

export const listCategories = () => rows("file_categories?select=id,name&order=created_at,id");
export const listFiles = () => rows("study_files?select=object_key,original_name,category_id,uploaded_at,preview_count&order=uploaded_at.desc,object_key");
export async function addCategory(name) {
  const [category] = await ownerRequest("/rest/v1/file_categories?select=id,name", {
    method:"POST", data:{ name }, extraHeaders:{ Prefer:"return=representation" }
  });
  return category;
}
export const moveFile = (key, categoryId) => ownerRequest("/rest/v1/study_files?object_key=eq." + encodeURIComponent(key), {
  method:"PATCH", data:{ category_id:categoryId }
});

export async function uploadFile(draft, categoryId) {
  const publish = () => ownerRequest("/rest/v1/rpc/publish_study_file", {
    method:"POST", data:{ p_key:draft.key, p_name:draft.file.name, p_category:categoryId }
  });
  if (draft.attempted) {
    try {
      await publish();
      return;
    } catch (error) {
      if (error.code !== "P0002") throw error;
    }
  }
  draft.attempted = true;
  const body = new FormData();
  body.append("", new Blob([draft.file], { type:draft.mime }), draft.key);
  await ownerRequest("/storage/v1/object/study-files/" + draft.key, { method:"POST", body });
  await publish();
}

async function signedLink(bucket, key, owner = false) {
  const request = owner ? ownerRequest : send;
  const route = "/object/sign/" + bucket + "/";
  const result = await request("/storage/v1" + route + key.split("/").map(encodeURIComponent).join("/"), {
    method:"POST", data:{ expiresIn:90 }
  });
  if (!result?.signedURL?.startsWith(route)) throw Error("Missing signed URL");
  return new URL("/storage/v1" + result.signedURL, projectUrl);
}

export async function downloadLink(file) {
  const url = await signedLink("study-files",file.object_key,true);
  url.searchParams.set("download",file.original_name);
  return url.href;
}

export async function readOriginal(file) {
  const url = await signedLink("study-files",file.object_key,true);
  const response = await fetch(url,{cache:"no-store"});
  if (!response.ok) throw Error("读取原件失败。");
  return response.blob();
}

export async function deleteFile(file) {
  const previews = Array.from({length:100},(_,i)=>file.object_key+"/"+(i+1)+".webp");
  for (const [bucket,prefixes] of [["study-previews",previews],["study-files",[file.object_key]]]) {
    await ownerRequest("/storage/v1/object/"+bucket,{method:"DELETE",data:{prefixes}});
  }
  await ownerRequest("/rest/v1/study_files?object_key=eq."+encodeURIComponent(file.object_key),{method:"DELETE"});
}

export const previewLink = async (file,page) => (await signedLink("study-previews",file.object_key+"/"+page+".webp")).href;

export async function savePreview(key, pages, progress) {
  let count = 0;
  for await (const image of pages) {
    const name = ++count + ".webp";
    const body = new FormData();
    body.append("",image,name);
    progress?.(count);
    await ownerRequest("/storage/v1/object/study-previews/"+key+"/"+name,{
      method:"POST", body, extraHeaders:{"x-upsert":"true"}
    });
  }
  if (!count) throw Error("预览没有可显示的页面。");
  await ownerRequest("/rest/v1/rpc/publish_study_preview",{
    method:"POST", data:{p_key:key,p_count:count}
  });
}
