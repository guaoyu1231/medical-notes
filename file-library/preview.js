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

async function wordText(file) {
  const zip = new DataView(await file.arrayBuffer());
  let end = zip.byteLength - 22;
  const firstPossibleEnd = Math.max(0, end - 65535);
  while (end >= firstPossibleEnd && (
    zip.getUint32(end,true) !== 0x06054b50 || end + 22 + zip.getUint16(end+20,true) !== zip.byteLength
  )) end--;
  if (end < firstPossibleEnd || end < 0) throw Error("无法读取 DOCX。");

  const decoder = new TextDecoder();
  let entry = zip.getUint32(end+16,true);
  for (let i=0; i<zip.getUint16(end+10,true); i++) {
    if (entry + 46 > end || zip.getUint32(entry,true) !== 0x02014b50) break;
    const size = zip.getUint16(entry+28,true);
    const name = decoder.decode(new Uint8Array(zip.buffer,entry+46,size));
    if (name === "word/document.xml") {
      const method = zip.getUint16(entry+10,true), length = zip.getUint32(entry+20,true);
      const expanded = zip.getUint32(entry+24,true), offset = zip.getUint32(entry+42,true);
      if (expanded > 20_000_000 || offset + 30 > entry || zip.getUint32(offset,true) !== 0x04034b50) break;
      const start = offset + 30 + zip.getUint16(offset+26,true) + zip.getUint16(offset+28,true);
      if (start + length > entry) break;
      const bytes = new Uint8Array(zip.buffer,start,length);
      if (![0,8].includes(method)) break;
      let xml;
      if (method === 0) xml = decoder.decode(bytes);
      if (method === 8) {
        const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        let count = 0;
        xml = "";
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            count += value.byteLength;
            if (count > 20_000_000) throw Error("DOCX 内容过大。");
            xml += decoder.decode(value,{stream:true});
          }
          xml += decoder.decode();
        } finally { await reader.cancel(); }
      }
      const doc = new DOMParser().parseFromString(xml,"application/xml");
      if (doc.querySelector("parsererror")) break;
      const ns = doc.documentElement.namespaceURI;
      const paragraphs = [...doc.getElementsByTagNameNS(ns,"p")].map(p =>
        [...p.getElementsByTagNameNS(ns,"t")].map(t=>t.textContent).join("")
      );
      if (paragraphs.some(text=>text.trim())) return paragraphs.join("\n");
      throw Error("DOCX 没有可提取的文字，请附 PDF。");
    }
    entry += 46 + size + zip.getUint16(entry+30,true) + zip.getUint16(entry+32,true);
  }
  throw Error("无法读取 DOCX。");
}

export function supportsPreview(ext) {
  return ext === "pdf" || ext === "docx" || imageTypes.has(ext) || textTypes.has(ext);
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

  if (ext !== "docx" && !textTypes.has(ext)) throw Error("这个格式需要附上一份 PDF 预览。");
  const source = ext === "docx" ? await wordText(file) : await file.text();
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
