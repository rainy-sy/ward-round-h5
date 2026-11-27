(function () {
  "use strict";

  const megabyte = 1024 * 1024;
  const limits = { image: 10 * megabyte, video: 50 * megabyte, audio: 50 * megabyte };
  const mimeByExtension = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    gif: "image/gif", avif: "image/avif", bmp: "image/bmp", heic: "image/heic",
    mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/mp4",
    mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg",
    opus: "audio/ogg", aac: "audio/aac", flac: "audio/flac",
  };
  const rendered = new WeakMap();
  let database;

  const HINT_TEXT = "图片单张 ≤10 MB，视频单个 ≤50 MB 且 ≤15 秒，音频单个 ≤50 MB。";

  function microphoneBlockedReason() {
    if (globalThis.isSecureContext === false) {
      return "当前地址是 HTTP，手机浏览器会禁用麦克风，所以录音按钮不可用。请改用 HTTPS 地址打开本页。";
    }
    if (!globalThis.MediaRecorder) {
      return "当前浏览器不支持网页录音。请改用 Chrome 或 Safari 打开，或点「选择文件」上传手机录好的音频。";
    }
    return "没有检测到可用的麦克风，请检查系统是否授予了麦克风权限，或点「选择文件」上传已有音频。";
  }

  function element(tag, className, label) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (label) node.textContent = label;
    return node;
  }

  function button(label) {
    const node = element("button", "btn", label);
    node.type = "button";
    return node;
  }

  function sizeText(size) {
    if (size < 1024) return `${size} B`;
    if (size < megabyte) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / megabyte).toFixed(1)} MB`;
  }

  function namedType(file) {
    const extension = file.name.split(".").pop().toLowerCase();
    const type = file.type.toLowerCase();
    if (extension === "m4a" && type === "video/mp4") return "audio/mp4";
    if (/^(image|video|audio)\/[a-z0-9.+-]+(?:;[^\r\n]*)?$/.test(type)) return type;
    return mimeByExtension[extension] || "";
  }

  function openDatabase() {
    if (!database) {
      database = new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) {
          reject(new Error("浏览器未提供本地附件存储。"));
          return;
        }
        const request = indexedDB.open("ward-round-demo-media", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("attachments", { keyPath: "id" });
        request.onsuccess = () => {
          request.result.onversionchange = () => {
            request.result.close();
            database = null;
          };
          resolve(request.result);
        };
        request.onerror = () => reject(request.error);
      }).catch(() => {
        database = null;
        throw new Error("无法打开此页面的本地附件存储，请检查浏览器权限或使用本地 HTTP 入口。");
      });
    }
    return database;
  }

  async function accessStore(mode, work) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("attachments", mode);
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => {
        const message = transaction.error?.name === "QuotaExceededError"
          ? "本地存储空间不足，请移除较大的附件后重试。"
          : "本地附件读写失败，请重试。";
        reject(new Error(message));
      };
      let result;
      try {
        result = work(transaction.objectStore("attachments"));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  }

  function attachmentUrl(id) {
    return `/api/attachments/${encodeURIComponent(id)}`;
  }

  async function remoteRequest(url, options, allowedStatuses = []) {
    const controller = new AbortController();
    const limit = options.method === "POST" ? 90_000 : 15_000;
    const timeout = setTimeout(() => controller.abort(), limit);
    try {
      let response;
      try {
        response = await fetch(url, { ...options, credentials: "same-origin", signal: controller.signal });
      } catch {
        throw new Error("无法连接附件服务，请检查网络后重试。");
      }
      const noContent = response.status === 204 || allowedStatuses.includes(response.status);
      const body = noContent ? null : await response.json().catch(() => null);
      if (response.ok || noContent) return body;

      const detail = body?.error?.message || body?.message || body?.error;
      const message = response.status === 401
        ? "登录已失效，请重新登录后继续。"
        : (typeof detail === "string" ? detail : "附件请求失败，请重试。");
      const error = new Error(message);
      error.status = response.status;
      if (response.status === 401) globalThis.dispatchEvent?.(new Event("round:session-expired"));
      throw error;
    } catch (error) {
      if (controller.signal.aborted) throw new Error("等待附件服务响应超时，可在当前表单重试。");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function discard(attachments, { remote = false } = {}) {
    if (!attachments?.length) return;
    if (remote) {
      const results = await Promise.allSettled(attachments.map(({ id }) =>
        remoteRequest(attachmentUrl(id), { method: "DELETE" }, [404])
      ));
      const failed = results.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
      return;
    }
    return accessStore("readwrite", (store) => {
      attachments.forEach(({ id }) => store.delete(id));
    });
  }

  async function uploadRemote(records, isClosed, { deptId, teacherId, recordId, onProgress }) {
    const uploaded = [];
    try {
      for (const record of records) {
        if (isClosed()) throw new Error("表单已关闭，附件保存取消。");
        const headers = {
          "Content-Type": record.type,
          "X-Filename": encodeURIComponent(record.name),
        };
        if (record.duration !== undefined) headers["X-Video-Duration"] = String(record.duration);
        if (deptId) headers["X-Department-Id"] = deptId;
        if (recordId) headers["X-Record-Id"] = recordId;
        const teacher = typeof teacherId === "function" ? teacherId() : teacherId;
        if (teacher) headers["X-Teacher-Id"] = teacher;
        if (globalThis.RoundUploads) {
          const attachment = await RoundUploads.send(record.blob, { name: record.name, type: record.type, deptId, teacherId: teacher, recordId, onProgress });
          uploaded.push(attachment);
          continue;
        }
        const result = await remoteRequest("/api/attachments", { method: "POST", headers, body: record.blob });
        const attachment = result?.attachment || result;
        if (!attachment || typeof attachment.id !== "string") throw new Error("附件服务未返回有效编号。");
        uploaded.push(attachment);
      }
      if (isClosed()) throw new Error("表单已关闭，附件保存取消。");
      return uploaded;
    } catch (error) {
      try {
        await discard(uploaded, { remote: true });
      } catch {
        // Retain the original upload error when the cleanup request also fails.
      }
      throw error;
    }
  }

  function durationOf(blob) {
    return new Promise((resolve, reject) => {
      const video = document.createElement("video");
      const url = URL.createObjectURL(blob);
      const timeout = setTimeout(() => fail(), 8000);

      function finish() {
        clearTimeout(timeout);
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
      }

      function fail() {
        finish();
        reject(new Error("无法读取视频时长，请尝试使用 MP4 或 WebM。"));
      }

      video.preload = "metadata";
      video.onloadedmetadata = () => {
        const duration = video.duration;
        if (!Number.isFinite(duration) || duration <= 0) {
          fail();
          return;
        }
        finish();
        resolve(duration);
      };
      video.onerror = fail;
      video.src = url;
    });
  }

  async function prepareFile(file) {
    const type = namedType(file);
    const category = type.split("/")[0];
    if (!category) throw new Error("请选择图片、视频或音频。");
    if (file.size === 0) throw new Error("文件为空。");
    if (file.size > limits[category]) throw new Error(`单个文件不得超过 ${limits[category] / megabyte} MB。`);
    const blob = file.type === type ? file : file.slice(0, file.size, type);
    const attachment = { name: file.name, type, blob };
    if (category !== "video") return attachment;
    const duration = await durationOf(blob);
    if (duration > 15) throw new Error("视频时长不得超过 15 秒。");
    return { ...attachment, duration };
  }

  async function watermarkImage(blob, text) {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    image.src = url;
    try {
      await image.decode();
      const canvas = element("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法创建图片画布。");
      context.drawImage(image, 0, 0);
      const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
      const fontSize = Math.max(10, Math.round(canvas.width * 0.025));
      const padding = Math.round(fontSize * 0.6);
      const lineHeight = Math.round(fontSize * 1.35);
      const height = Math.min(canvas.height, padding * 2 + lineHeight * lines.length);
      const width = Math.max(1, canvas.width - padding * 2);
      context.fillStyle = "rgba(0, 0, 0, 0.62)";
      context.fillRect(0, canvas.height - height, canvas.width, height);
      context.fillStyle = "white";
      context.font = `${fontSize}px "Microsoft YaHei", sans-serif`;
      context.textBaseline = "top";
      lines.forEach((line, index) => {
        context.fillText(line, padding, canvas.height - height + padding + index * lineHeight, width);
      });

      const format = ["image/jpeg", "image/webp"].includes(blob.type) ? blob.type : "image/png";
      const encode = (quality) => new Promise((resolve) => canvas.toBlob(resolve, format, quality));
      let output = await encode(0.92);
      if (output?.size > limits.image && format !== "image/png") output = await encode(0.8);
      if (!output || output.size > limits.image) {
        throw new Error("水印图片超过 10 MB 或无法导出，请更换较小的图片。");
      }
      return output;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function markedName(name, type) {
    const extension = { "image/jpeg": "jpg", "image/webp": "webp", "image/png": "png" }[type];
    return `${name.replace(/\.[^.]+$/, "")}.${extension}`;
  }

  function attachmentId() {
    return globalThis.crypto.randomUUID?.() || Array.from(
      globalThis.crypto.getRandomValues(new Uint8Array(16)),
      (value) => value.toString(16).padStart(2, "0")
    ).join("");
  }

  function stopTracks(stream) {
    stream.getTracks().forEach((track) => track.stop());
  }

  function recordingName(type) {
    const extension = { "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3" };
    const instant = new Date().toISOString().replace(/[:.]/g, "-");
    return `现场录音-${instant}.${extension[type.split(";")[0]] || "webm"}`;
  }

  function microphoneError(error) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "麦克风访问被拒绝，请在浏览器允许后重试，或添加已有音频。";
    }
    if (error.name === "NotFoundError") return "未找到可用麦克风，可添加已有音频。";
    if (error.name === "NotReadableError") return "无法读取麦克风，请检查是否被其他应用占用，或添加已有音频。";
    return "无法启动录音，可添加已有音频。";
  }

  function create(host, { onChange, watermark, remote = false, deptId, teacherId, recordId, reportLayout = false } = {}) {
    const panel = element("div", "media-editor field");
    const hint = element("p", "muted media-hint", HINT_TEXT);
    const input = element("input", "media-file");
    input.type = "file";
    input.accept = "image/*,video/*,audio/*,.m4a,.ogg,.opus,.webm,.heic";
    input.multiple = true;
    input.setAttribute("aria-label", "添加图片、视频或音频");
    const hasMicrophone = Boolean(globalThis.navigator?.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
    const blockedMicrophone = hasMicrophone ? "" : microphoneBlockedReason();
    const record = button("开始录音");
    const feedback = element("p", "media-feedback muted");
    const recordingFeedback = reportLayout ? element("p", "media-feedback muted") : feedback;
    for (const status of new Set([feedback, recordingFeedback])) status.setAttribute("role", "status");
    const items = element("ul", "media-drafts");
    const uploadItem = reportLayout ? element("li") : null;
    if (reportLayout) {
      panel.className = "media-editor report-media-editor";
      record.classList.add("report-record-trigger");
      const microphone = element("section", "card report-media-section");
      microphone.append(element("h2", "", "内容录音"), record, recordingFeedback);
      if (blockedMicrophone) microphone.append(element("p", "media-hint media-hint-warn", blockedMicrophone));
      const attachments = element("section", "card report-media-section");
      const picker = element("label", "report-upload-picker");
      const plus = element("span", "report-upload-plus", "+");
      plus.setAttribute("aria-hidden", "true");
      picker.append(input, plus, element("span", "", "添加文件"));
      uploadItem.append(picker);
      items.append(uploadItem);
      attachments.append(element("h2", "", "图片／视频／音频（选传）"), hint, items, feedback);
      panel.append(microphone, attachments);
    } else {
      if (blockedMicrophone) {
        hint.textContent = blockedMicrophone;
        hint.classList.add("media-hint-warn");
        feedback.textContent = "也可以点「选择文件」上传手机已录好的音频。";
      }
      panel.append(input, record, hint, feedback, items);
    }
    host.replaceChildren(panel);

    const drafts = [];
    const previews = new Map();
    let fileQueue = null;
    let recorder = null;
    let requestPending = false;
    let stopping = false;
    let saving = false;
    let destroyed = false;

    function update() {
      if (destroyed) return;
      input.disabled = saving || Boolean(fileQueue);
      record.disabled = !hasMicrophone || saving || requestPending || stopping;
      record.textContent = requestPending ? "等待麦克风权限…" : stopping ? "正在保存录音…" : recorder ? "停止录音" : "开始录音";
      record.classList.toggle("is-recording", Boolean(recorder));
      const draftCards = drafts.map((draft, index) => {
        const item = element("li", "media-draft");
        const name = element("span", "media-name", `${draft.name} · ${sizeText(draft.blob.size)}`);
        const remove = button("移除");
        remove.disabled = saving;
        remove.setAttribute("aria-label", `移除 ${draft.name}`);
        remove.onclick = () => {
          const preview = previews.get(draft);
          if (preview) URL.revokeObjectURL(preview);
          previews.delete(draft);
          drafts.splice(index, 1);
          update();
        };
        if (reportLayout) {
          const category = draft.type.split("/")[0];
          const visual = element("span", "report-draft-visual", { image: "图片", video: "视频", audio: "音频" }[category]);
          if (category === "image") {
            if (!previews.has(draft)) previews.set(draft, URL.createObjectURL(draft.blob));
            const image = element("img");
            image.alt = "";
            image.onerror = () => image.remove();
            image.src = previews.get(draft);
            visual.append(image);
          }
          name.title = name.textContent;
          item.append(visual);
        }
        item.append(name, remove);
        return item;
      });
      if (uploadItem) {
        items.querySelectorAll(".media-draft").forEach(item => item.remove());
        uploadItem.before(...draftCards);
      } else {
        items.replaceChildren(...draftCards);
      }
      onChange?.({ count: drafts.length, recording: Boolean(recorder), busy: Boolean(fileQueue || requestPending || stopping || saving) });
    }

    input.onchange = () => {
      const selected = Array.from(input.files || []);
      input.value = "";
      if (!selected.length || destroyed || saving) return;
      feedback.textContent = "正在检查附件…";
      fileQueue = (async () => {
        const errors = [];
        for (const file of selected) {
          try {
            const prepared = await prepareFile(file);
            if (destroyed) return;
            drafts.push(prepared);
          } catch (error) {
            errors.push(`${file.name}：${error.message}`);
          }
        }
        if (!destroyed) feedback.textContent = errors.join(" ");
      })().finally(() => {
        fileQueue = null;
        update();
      });
      update();
    };

    record.onclick = async () => {
      if (recorder) {
        stopping = true;
        if (recorder.state !== "inactive") recorder.stop();
        update();
        return;
      }

      let stream;
      requestPending = true;
      recordingFeedback.textContent = "";
      update();
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        if (destroyed) {
          stopTracks(stream);
          return;
        }
        const active = new MediaRecorder(stream);
        const chunks = [];
        let bytes = 0;
        let failure = "";
        active.ondataavailable = ({ data }) => {
          if (destroyed || failure || !data.size) return;
          bytes += data.size;
          if (bytes > limits.audio) {
            failure = "录音超过 50 MB，请缩短录音后重试。";
            if (active.state !== "inactive") active.stop();
            return;
          }
          chunks.push(data);
        };
        active.onerror = () => {
          failure = "录音中断，可重试或添加已有音频。";
          if (active.state !== "inactive") active.stop();
        };
        active.onstop = () => {
          stopTracks(stream);
          if (destroyed) return;
          recorder = null;
          stopping = false;
          if (failure) {
            recordingFeedback.textContent = failure;
          } else if (bytes) {
            // 只保留主类型，避免 audio/webm;codecs=opus 这类带参数的类型影响服务端校验。
            const type = (active.mimeType || chunks[0].type || "audio/webm").split(";")[0].trim();
            const blob = new Blob(chunks, { type });
            drafts.push({ name: recordingName(type), type, blob });
            recordingFeedback.textContent = "录音已加入待保存附件。";
          } else {
            recordingFeedback.textContent = "录音没有内容，请重试或添加已有音频。";
          }
          update();
        };
        active.start(500);
        recorder = active;
        recordingFeedback.textContent = "正在录音";
      } catch (error) {
        if (stream) stopTracks(stream);
        if (!destroyed) recordingFeedback.textContent = microphoneError(error);
      } finally {
        requestPending = false;
        update();
      }
    };

    queueMicrotask(update);

    return {
      async save() {
        if (destroyed) throw new Error("附件编辑已关闭，请重新打开表单。");
        if (requestPending || recorder) throw new Error("请先完成或停止录音，再提交记录。");
        if (saving) throw new Error("附件正在保存，请稍候。");
        saving = true;
        update();
        try {
          await fileQueue;
          const text = watermark?.()?.trim();
          const records = [];
          for (const draft of drafts) {
            let { name, type, blob } = draft;
            if (!remote && text && type.startsWith("image/")) {
              try {
                blob = await watermarkImage(blob, text);
                if (blob.type !== type) name = markedName(name, blob.type);
                type = blob.type;
              } catch (error) {
                throw new Error(`${name} 无法添加水印：${error.message}`);
              }
            }
            const record = { id: remote ? undefined : attachmentId(), name, type, size: blob.size, blob };
            if (draft.duration !== undefined) record.duration = draft.duration;
            records.push(record);
          }
          if (destroyed) throw new Error("表单已关闭，附件保存取消。");
          if (!records.length) return [];
          if (remote) {
            const uploadDept = typeof deptId === "function" ? deptId() : deptId;
            const uploaded = await uploadRemote(records, () => destroyed, { deptId: uploadDept, teacherId, recordId, onProgress: progress => {
              if (destroyed) return;
              if (progress.phase === "hashing") feedback.textContent = "正在读取材料…";
              else if (progress.phase === "saving") feedback.textContent = "当前文件已上传，正在等待服务端校验和保存…";
              else if (progress.phase === "complete") feedback.textContent = "当前文件已保存。";
              else feedback.textContent = `当前文件 ${progress.percent}%${progress.resumed ? "，继续上传未完成部分" : ""}`;
            } });
            if (!destroyed) feedback.textContent = "材料已保存，正在提交记录…";
            return uploaded;
          }
          await accessStore("readwrite", (store) => records.forEach((entry) => store.put(entry)));
          const attachments = records.map(({ blob, ...metadata }) => metadata);
          if (destroyed) {
            await discard(attachments);
            throw new Error("表单已关闭，附件保存取消。");
          }
          return attachments;
        } catch (error) {
          if (!destroyed) feedback.textContent = "";
          throw error;
        } finally {
          saving = false;
          update();
        }
      },
      clearFeedback: () => { if (!destroyed) feedback.textContent = ""; },
      discard: (attachments) => discard(attachments, { remote }),
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (recorder) {
          if (recorder.state !== "inactive") recorder.stop();
          stopTracks(recorder.stream);
        }
        previews.forEach(url => URL.revokeObjectURL(url));
        previews.clear();
        drafts.length = 0;
        panel.remove();
      },
    };
  }

  function attachmentCard(entry, url) {
    const item = element("div", "media-attachment");
    const category = entry.type.split("/")[0];
    const preview = { image: "img", video: "video", audio: "audio" }[category];
    if (preview) {
      const viewer = element(preview, "media-preview");
      const message = element("p", "muted", "附件无法预览，请重新打开记录或尝试下载。");
      message.hidden = true;
      viewer.onerror = () => { message.hidden = false; };
      viewer.style.maxWidth = "100%";
      if (category === "image") {
        viewer.alt = entry.name;
        viewer.loading = "lazy";
      } else {
        viewer.controls = true;
        viewer.preload = "metadata";
        if (category === "video") viewer.playsInline = true;
      }
      viewer.src = url;
      item.append(viewer, message);
    }
    item.append(element("p", "media-name", `${entry.name} · ${sizeText(entry.size)}`));
    const download = element("a", "btn", "下载附件");
    download.href = url;
    download.download = entry.name;
    item.append(download);
    return item;
  }

  function render(host, attachments = [], { remote = false } = {}) {
    rendered.get(host)?.();
    const panel = element("div", "media-attachments");
    const urls = [];
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
      panel.remove();
      rendered.delete(host);
    };
    rendered.set(host, cleanup);
    host.replaceChildren(panel);

    if (!attachments.length) {
      panel.append(element("p", "muted", "暂无现场附件"));
      return cleanup;
    }

    if (remote) {
      panel.append(...attachments.map(entry => attachmentCard(entry, attachmentUrl(entry.id))));
      return cleanup;
    }

    panel.append(element("p", "muted", "正在读取本地附件…"));
    accessStore("readonly", (store) => attachments.map(({ id }) => store.get(id)))
      .then((requests) => {
        if (closed) return;
        panel.replaceChildren(...requests.map((request, index) => {
          const entry = request.result;
          if (!entry?.blob) {
            return element("p", "muted", `${attachments[index].name} · 此浏览器未找到附件`);
          }

          const url = URL.createObjectURL(entry.blob);
          urls.push(url);
          return attachmentCard(entry, url);
        }));
      })
      .catch((error) => {
        if (!closed) panel.replaceChildren(element("p", "muted", error.message));
      });
    return cleanup;
  }

  globalThis.RoundMedia = { create, render, discard };
})();
