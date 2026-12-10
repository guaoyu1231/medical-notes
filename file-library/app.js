import * as api from "./api.js";
import { previewPages, supportsPreview } from "./preview.js";

const noteRoutes = new Set(["note", "node", "catalog", "updates", "search", "about"]);
const studyRoutes = new Set(["read", "map", "tasks", "quiz", "result", "book"]);
function routeOldLink() {
  const route = location.hash.slice(1).split("/")[0];
  const archive = noteRoutes.has(route) ? "library.html" : studyRoutes.has(route) ? "workbench.html" : "";
  if (archive) location.replace(archive + location.hash);
  return Boolean(archive);
}
if (!routeOldLink()) {
  window.addEventListener("hashchange", routeOldLink);
  start();
}

function start() {
  const byId = id => document.getElementById(id);
  const categoryNav = byId("categories"), fileList = byId("files"), notice = byId("notice");
  const dialog = byId("form-dialog"), formStatus = byId("form-status");
  const loginForm = byId("login-form"), uploadForm = byId("upload-form");
  const categoryForm = byId("category-form"), moveForm = byId("move-form");
  const uploadButton = byId("upload"), logoutButton = byId("logout"), newCategory = byId("new-category");
  const closeButton = byId("close-dialog"), previewForm = byId("preview-form");
  const viewer = byId("preview-dialog"), previewList = byId("preview-pages");
  const deleteForm = byId("delete-form");
  let viewedKey = "", previewObserver;
  const defaultCategories = ["内科学", "妇科学", "儿科学", "其他"].map((name, i) => ({ id:"default-" + i, name }));
  const mimes = {
    pdf:"application/pdf", doc:"application/msword", docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ppt:"application/vnd.ms-powerpoint", pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",
    xls:"application/vnd.ms-excel", xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    jpg:"image/jpeg", jpeg:"image/jpeg", png:"image/png", webp:"image/webp", gif:"image/gif",
    txt:"text/plain", md:"text/markdown", csv:"text/csv"
  };
  const names = new Intl.DateTimeFormat("zh-CN", { year:"numeric", month:"2-digit", day:"2-digit" });
  let categories = defaultCategories, files = [], category = "", loadState = "loading";
  let admin = false, busy = false, draft, movingFile, afterLogin;
  let categoryFromUpload = false;
  const backToUpload = byId("back-upload");
  const fileInput = uploadForm.elements.file;
  fileInput.accept = Object.keys(mimes).map(ext => "." + ext).join(",");
  const extension = name => name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  const el = (tag, content, className) => {
    const node = document.createElement(tag);
    if (content) node.textContent = content;
    if (className) node.className = className;
    return node;
  };
  function button(label, action) {
    const control = el("button", label);
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  }

  function render() {
    const current = categories.find(item => item.id === category);
    byId("category-title").textContent = current?.name || "全部文件";
    const navItems = [{ id:"", name:"全部文件" }, ...categories];
    categoryNav.replaceChildren(...navItems.map(item => {
      const control = button(item.name, () => {
        category = item.id;
        notice.textContent = "";
        render();
        categoryNav.querySelector("[aria-current]")?.focus();
      });
      if (item.id === category) control.setAttribute("aria-current", "true");
      return control;
    }));
    logoutButton.hidden = !admin;
    newCategory.hidden = !admin;
    const visible = category ? files.filter(file => file.category_id === category) : files;
    byId("count").textContent = loadState === "ready" ? visible.length + " 个文件" : "";
    if (loadState !== "ready" || !visible.length) {
      const messages = {
        loading:"正在加载文件…", unavailable:"文件库正在配置。", error:"文件列表加载失败。", ready:"这个分类还没有文件。"
      };
      const empty = el("div", messages[loadState], "empty");
      if (loadState === "error") empty.append(button("重试", load));
      if (loadState === "ready" && admin) empty.append(button("上传文件", openUpload));
      fileList.replaceChildren(empty);
      return;
    }
    const label = el("div", "", "file-row header");
    label.append(el("span", "文件名"), el("span", "格式"), el("span", "上传日期"), el("span", "操作"));
    fileList.replaceChildren(label, ...visible.map(fileRow));
  }

  function fileRow(file) {
    const row = el("div", "", "file-row");
    const title = el("span", file.original_name, "file-name");
    const date = el("time", names.format(new Date(file.uploaded_at)));
    date.dateTime = file.uploaded_at;
    const actions = el("div", "", "file-actions");
    if (file.preview_count) {
      const open = el("a","打开");
      open.href = "#view/" + encodeURIComponent(file.object_key);
      actions.append(open);
    }
    else actions.append(el("small", "暂无预览"));
    if (admin) {
      const download = button("下载原件", async () => {
        download.disabled = true;
        notice.textContent = "";
        try {
          const link = el("a");
          link.href = await api.downloadLink(file);
          link.download = file.original_name;
          document.body.append(link);
          link.click();
          link.remove();
        } catch {
          notice.textContent = "下载失败，请确认已登录后重试。";
        } finally {
          download.disabled = false;
        }
      });
      actions.append(download,button("改分类", () => {
        movingFile = file;
        fillCategories(moveForm.elements.category, file.category_id);
        show(moveForm,"修改分类");
        byId("move-filename").textContent = file.original_name;
      }));
      if (!file.preview_count) actions.append(button("补预览", () => {
        movingFile = file;
        previewForm.reset();
        byId("preview-from-original").hidden = !supportsPreview(extension(file.original_name));
        show(previewForm,"添加在线预览");
      }));
      const remove = button("删除", () => {
        movingFile = file;
        byId("delete-name").textContent = file.original_name;
        show(deleteForm,"删除文件");
      });
      remove.className = "danger-text";
      actions.append(remove);
    }
    row.append(title,el("small",extension(file.original_name)?.toUpperCase()),date,actions);
    return row;
  }

  function followPreviewLink() {
    const match = /^#view\/([^/]+)$/.exec(location.hash);
    if (!match) {
      if (viewer.open) viewer.close();
      return;
    }
    if (loadState !== "ready") return;
    const file = files.find(item => encodeURIComponent(item.object_key) === match[1]);
    if (!file?.preview_count) {
      if (viewer.open) viewer.close();
      notice.textContent = "这份文件暂无可打开的预览。";
      return;
    }
    if (viewedKey === file.object_key && viewer.open) return;
    viewedKey = file.object_key;
    previewObserver?.disconnect();
    byId("preview-title").textContent = file.original_name;
    byId("preview-status").textContent = file.preview_count + " 页";
    previewList.replaceChildren();
    previewObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        previewObserver.unobserve(entry.target);
        loadPage(file, Number(entry.target.dataset.page), entry.target);
      }
    }, {root:viewer,rootMargin:"400px"});
    for (let page=1; page<=file.preview_count; page++) {
      const section = el("section","","preview-page");
      section.dataset.page = page;
      section.append(el("small","第 " + page + " 页"), el("p","正在加载…","page-placeholder"));
      previewList.append(section);
      previewObserver.observe(section);
    }
    if (!viewer.open) viewer.showModal();
    viewer.scrollTop = 0;
  }

  async function loadPage(file,page,section) {
    try {
      const image = new Image();
      image.src = await api.previewLink(file,page);
      image.alt = file.original_name + "，第 " + page + " 页";
      await image.decode();
      section.lastElementChild.replaceWith(image);
    } catch {
      section.lastElementChild.replaceWith(button("重新加载第 " + page + " 页", () => loadPage(file,page,section)));
    }
  }
  window.addEventListener("hashchange",followPreviewLink);
  byId("close-preview").addEventListener("click",() => viewer.close());
  viewer.addEventListener("close",() => {
    previewObserver?.disconnect();
    previewList.replaceChildren();
    viewedKey = "";
    if (location.hash.startsWith("#view/")) history.replaceState(null,"","#home");
  });

  async function load() {
    if (!api.configured) {
      loadState = "unavailable";
      render();
      return;
    }
    try {
      [categories, files] = await Promise.all([api.listCategories(), api.listFiles()]);
      if (!categories.some(item => item.id === category)) category = "";
      loadState = "ready";
    } catch {
      loadState = "error";
    }
    render();
    followPreviewLink();
  }
  async function checkAdmin() {
    try {
      admin = await api.isAdmin();
    } catch {
      admin = false;
    }
    render();
  }

  function fillCategories(select, requested) {
    select.replaceChildren(...categories.map(item => new Option(item.name, item.id)));
    if (categories.some(item => item.id === requested)) select.value = requested;
  }
  function show(form, title) {
    byId("dialog-title").textContent = title;
    for (const child of dialog.querySelectorAll("form")) child.hidden = child !== form;
    formStatus.textContent = "";
    if (!dialog.open) dialog.showModal();
    form?.querySelector("input,select")?.focus();
  }
  function openUpload() {
    if (!api.configured) {
      show(null, "上传文件");
      formStatus.textContent = "上传服务正在配置。";
    } else if (!admin) {
      afterLogin = openUpload;
      show(loginForm, "管理员登录");
    } else if (loadState !== "ready") {
      notice.textContent = "请在文件列表加载完成后再上传。";
    } else {
      fillCategories(uploadForm.elements.category, category || categories.at(-1)?.id);
      show(uploadForm, "上传文件");
    }
  }
  async function submit(form, working, action, failure, resume) {
    if (busy || form.hidden) return;
    const active = [...form.elements].filter(control => !control.disabled);
    busy = true;
    form.setAttribute("aria-busy", "true");
    for (const control of active) control.disabled = true;
    closeButton.disabled = true;
    formStatus.textContent = working;
    try {
      await action();
    } catch (error) {
      if (resume && error.status === 401) {
        admin = false;
        render();
        afterLogin = resume;
        show(loginForm, "重新登录");
        formStatus.textContent = "登录已过期，登录后可以继续。";
      } else {
        formStatus.textContent = failure(error);
      }
    } finally {
      busy = false;
      form.removeAttribute("aria-busy");
      for (const control of active) control.disabled = false;
      closeButton.disabled = false;
      if (dialog.open && !form.hidden) form.querySelector("button.primary")?.focus();
    }
  }
  uploadButton.addEventListener("click", openUpload);
  function openCategoryForm(fromUpload) {
    categoryFromUpload = fromUpload;
    backToUpload.hidden = !fromUpload;
    show(categoryForm, "新建分类");
  }

  newCategory.addEventListener("click", () => openCategoryForm(false));
  byId("upload-new-category").addEventListener("click", () => openCategoryForm(true));
  backToUpload.addEventListener("click", () => show(uploadForm, "上传文件"));
  closeButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => { loginForm.elements.password.value = ""; });
  logoutButton.addEventListener("click", async () => {
    admin = false;
    await api.logout();
    uploadForm.reset();
    draft = null;
    render();
    uploadButton.focus();
  });
  loginForm.addEventListener("submit", event => {
    event.preventDefault();
    const { email, password } = loginForm.elements;
    const credentials = [email.value.trim(), password.value];
    password.value = "";
    submit(loginForm, "正在登录…", async () => {
      await api.login(...credentials);
      admin = true;
      render();
      const next = afterLogin || openUpload;
      afterLogin = null;
      next();
    }, error => error.status === 400 || error.status === 403 ? "登录失败，请核对管理员邮箱和密码。" : "登录服务暂时不可用，请重试。");
  });

  fileInput.addEventListener("change", () => {
    draft = null;
    const selected = fileInput.files[0];
    const type = extension(selected?.name ?? "");
    byId("preview-source").hidden = !selected || (type !== "docx" && supportsPreview(type));
    uploadForm.elements.preview.value = "";
    formStatus.textContent = "";
  });

  function invalidPreview(file) {
    return file && (extension(file.name) !== "pdf" || !file.size || file.size > 25000000);
  }

  async function generatePreview(key,file,ext) {
    formStatus.textContent = "正在生成在线预览…";
    await api.savePreview(key,previewPages(file,ext),page => {
      formStatus.textContent = "正在上传预览第 " + page + " 页…";
    });
  }

  byId("preview-from-original").addEventListener("click",() => {
    submit(previewForm,"正在读取原件…",async () => {
      const original = await api.readOriginal(movingFile);
      await generatePreview(movingFile.object_key,original,extension(movingFile.original_name));
      dialog.close();
      notice.textContent = "在线预览已发布。";
      await load();
    },() => "无法自动生成预览，请附一份 PDF。",() => show(previewForm,"添加在线预览"));
  });

  deleteForm.addEventListener("submit", event => {
    event.preventDefault();
    submit(deleteForm,"正在删除…",async () => {
      await api.deleteFile(movingFile);
      dialog.close();
      notice.textContent = "文件已删除。";
      await load();
    },() => "删除未完成，可以再次确认删除。",() => show(deleteForm,"删除文件"));
  });

  previewForm.addEventListener("submit",event => {
    event.preventDefault();
    const file = previewForm.elements.preview.files[0];
    if (!file || invalidPreview(file)) {
      formStatus.textContent = "请选择 25 MB 以内的 PDF 文件。";
      return;
    }
    submit(previewForm,"正在生成在线预览…",async () => {
      await generatePreview(movingFile.object_key,file,"pdf");
      previewForm.reset();
      dialog.close();
      notice.textContent = "在线预览已发布。";
      await load();
    },() => "预览生成失败，请检查 PDF 后重试。",() => show(previewForm,"添加在线预览"));
  });
  uploadForm.addEventListener("submit", event => {
    event.preventDefault();
    const file = fileInput.files[0], categoryId = uploadForm.elements.category.value;
    if (!file) return;
    const ext = extension(file.name);
    if (!ext || !Object.hasOwn(mimes, ext) || Array.from(file.name).length > 255 || /[\x00-\x1f\x7f/\\]/.test(file.name)) {
      formStatus.textContent = "请选择支持的文件格式，并检查文件名。";
      return;
    }
    if (!file.size || file.size > 25000000) {
      formStatus.textContent = "请选择大小介于 1 字节和 25 MB 之间的文件。";
      return;
    }
    const supplement = uploadForm.elements.preview.files[0];
    if (invalidPreview(supplement)) {
      formStatus.textContent = "预览需要 25 MB 以内的 PDF。可清空预览选择，只上传原件。";
      return;
    }
    const source = supplement || (supportsPreview(ext) ? file : null);
    draft ??= { file, key:crypto.randomUUID() + "." + ext, mime:mimes[ext], attempted:false };
    submit(uploadForm, "正在上传文件…", async () => {
      await api.uploadFile(draft, categoryId);
      let message = "原件已上传。访客预览可稍后补充。";
      if (source) {
        try {
          await generatePreview(draft.key, source, source === file ? ext : "pdf");
          message = "原件已上传，访客可在线查看。";
        } catch {
          message = "原件已上传。预览生成失败，可以用「补预览」重试。";
        }
      }
      draft = null;
      uploadForm.reset();
      byId("preview-source").hidden = true;
      category = categoryId;
      dialog.close();
      notice.textContent = message;
      await load();
    }, error => error.status === 413 ? "文件超过存储限制。" : "原件上传失败，所选文件和分类已保留，可以重试。", () => show(uploadForm, "上传文件"));
  });

  categoryForm.addEventListener("submit", event => {
    event.preventDefault();
    const name = categoryForm.elements.name.value.trim();
    if (!name) { formStatus.textContent = "请输入分类名称。"; return; }
    submit(categoryForm, "正在创建…", async () => {
      const created = await api.addCategory(name);
      categories.push(created);
      categoryForm.reset();
      category = created.id;
      render();
      if (categoryFromUpload) {
        fillCategories(uploadForm.elements.category, created.id);
        show(uploadForm, "上传文件");
        formStatus.textContent = "新分类已选中，可以继续上传。";
      } else {
        dialog.close();
        notice.textContent = "分类已创建。";
      }
    }, error => error.status === 409 ? "这个分类名称已存在。" : "创建失败，可以重试。", () => show(categoryForm, "新建分类"));
  });

  moveForm.addEventListener("submit", event => {
    event.preventDefault();
    const destination = moveForm.elements.category.value;
    submit(moveForm, "正在保存…", async () => {
      await api.moveFile(movingFile.object_key, destination);
      dialog.close();
      await load();
      notice.textContent = "分类已更新。";
    }, () => "修改失败，可以重试。", () => show(moveForm, "修改分类"));
  });

  render();
  load();
  if (api.configured) checkAdmin();
}
