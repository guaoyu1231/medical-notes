const maxPages = 100;
const pdfSource = "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/";
const textTypes = new Set(["txt","md","csv"]);
const imageTypes = new Set(["png","jpg","jpeg","gif","webp"]);

function canvas(width, height) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  return element;
}

function encode(element) {
  return new Promise((resolve, reject) => {
    element.toBlob(page => {
      if (page?.type === "image/webp" && page.size <= 3000000) resolve(page);
      else reject(Error("无法生成预览图片。"));
    }, "image/webp", 0.83);
  });
}

export function supportsPreview(ext) {
  return ext === "pdf" || imageTypes.has(ext) || textTypes.has(ext);
}

export async function* previewPages(file, ext) {
  if (ext === "pdf") {
    const pdfjs = await import(pdfSource + "build/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = pdfSource + "build/pdf.worker.min.mjs";
    const task = pdfjs.getDocument({
      data:new Uint8Array(await file.arrayBuffer()),
      cMapUrl:pdfSource + "cmaps/", cMapPacked:true,
      standardFontDataUrl:pdfSource + "standard_fonts/", wasmUrl:pdfSource + "wasm/",
      isEvalSupported:false
    });
    try {
      const pdf = await task.promise;
      for (let i=1; i<=Math.min(pdf.numPages,maxPages); i++) {
        const page = await pdf.getPage(i);
        const base = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:Math.min(1350/base.width,1800/base.height)});
        const image = canvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
        await page.render({canvas:image,canvasContext:image.getContext("2d"),viewport}).promise;
        yield await encode(image);
        page.cleanup();
      }
    } finally { await task.destroy(); }
    return;
  }

  if (imageTypes.has(ext)) {
    const source = await createImageBitmap(file);
    try {
      const scale = Math.min(1,1350/source.width,1800/source.height);
      const image = canvas(Math.max(1,Math.round(source.width*scale)),Math.max(1,Math.round(source.height*scale)));
      const ctx = image.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0,0,image.width,image.height);
      ctx.drawImage(source,0,0,image.width,image.height);
      yield await encode(image);
    } finally { source.close(); }
    return;
  }

  if (!textTypes.has(ext)) throw Error("这个格式需要附上一份 PDF 预览。");
  const source = await file.text();
  const image = canvas(1200,1500), ctx = image.getContext("2d");
  const reset = () => {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,image.width,image.height);
    ctx.fillStyle = "#20332b";
    ctx.font = '24px "Microsoft YaHei", sans-serif';
  };
  reset();
  let row = 0, count = 0;
  // Limit line width by character count so long unbroken lines stay readable.
  for (const line of source.split(/\r?\n/)) {
    const segments = line.match(/.{1,43}/gu) || [""];
    for (const segment of segments) {
      ctx.fillText(segment,65,68+row*37,1070);
      if (++row === 38) {
        yield await encode(image);
        if (++count === maxPages) return;
        row = 0;
        reset();
      }
    }
  }
  if (row) yield await encode(image);
}
