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

  const mediaIcons = {
    image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m3 17 5-5 4 4 4-5 5 5"/>',
    video: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/>'
  };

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
        const request = indexedDB.open("ward-round-media-cache", 1);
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

  async function uploadRemote(records, isClosed, { deptId, teacherId, recordId, onProgress, capture }) {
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
          const attachment = await RoundUploads.send(record.blob, { name: record.name, type: record.type, deptId, teacherId: teacher, recordId, onProgress, capture, deferWatermark:true });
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
      return "请在浏览器允许使用麦克风后重试，或填写文字总结。";
    }
    if (error.name === "NotFoundError") return "未找到可用麦克风，可以填写文字总结。";
    if (error.name === "NotReadableError") return "麦克风暂时无法使用，请检查是否被其他应用占用。";
    return "无法启动录音，请重试或填写文字总结。";
  }

  function create(host, { onChange, watermark, remote = false, deptId, teacherId, recordId, allowAlbum = true, existing = () => [], type:activity, policy, transcriptionConfigured = false, previewRecording, savedRecordingMemo } = {}) {
    const panel = element("div", "media-editor report-media-editor");
    const allowed = kind => !policy || (kind === 'audio' ? policy.audio && policy.summary !== 'hidden' : policy[kind] !== 'hidden');
    const titles = {
      image: allowAlbum ? '选择照片' : '拍摄照片',
      video: allowAlbum ? '选择视频' : '拍摄视频'
    };
    const kinds = Object.keys(titles).filter(allowed);
    const sources = element('div','report-upload-sources');
    const pickers = kinds.map(kind => {
      const label = element('label','report-upload-picker');
      const input = element('input','media-file');
      input.type = 'file';
      input.accept = kind+'/*';
      input.multiple = allowAlbum;
      if (!allowAlbum) input.setAttribute('capture','environment');
      input.setAttribute('aria-label',titles[kind]);
      label.innerHTML = '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+mediaIcons[kind]+'</svg>';
      label.append(element('span','',titles[kind]),input);
      sources.append(label);
      return input;
    });
    const hasMicrophone = Boolean(globalThis.navigator?.mediaDevices?.getUserMedia && globalThis.MediaRecorder);
    const record = button("开始录音");
    record.classList.add("report-record-trigger");
    const pause = button("暂停");
    const finish = button("结束录音");
    pause.hidden = finish.hidden = true;
    const timer = element("output","","00:00");
    timer.setAttribute('aria-live','off');
    const recordingState = element("span", "report-record-state", "未开始录音");
    recordingState.setAttribute('role','status');
    let ticker, elapsed=0, segment=0;
    function tick(){
      const seconds=Math.floor((elapsed+(segment?Date.now()-segment:0))/1000);
      timer.textContent=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
    }
    pause.onclick=()=>{
      if(recorder?.state==='recording'){
        recorder.pause();elapsed+=Date.now()-segment;segment=0;
        pause.textContent='继续录音';
      } else if (recorder?.state==='paused'){
        recorder.resume();segment=Date.now();pause.textContent='暂停';
      }
      tick();
      update();
    };
    const feedback = element("p", "media-feedback muted");
    const recordingFeedback = element("p", "media-feedback muted");
    for (const status of [feedback, recordingFeedback]) status.setAttribute("role", "status");
    const items = element("ul", "media-drafts");
    const audioItems = element("ul", "media-drafts report-audio-drafts");
    const summaryPreview = element('section','report-ai-preview');
    summaryPreview.hidden = true;
    const summaryHeading = element('h3','',RoundStore.summaryFramework(activity).title+' · 按录音框架自动生成');
    const summaryStatus = element('p','muted');
    summaryStatus.setAttribute('role','status');
    const summarySections = element('dl','record-summary-sections');
    const transcriptPanel = element('details');
    const transcriptBody = element('p','report-ai-transcript');
    transcriptPanel.append(element('summary','','查看转写原文'),transcriptBody);
    const retrySummary = button('重试生成');
    const skipSummary = button('稍后生成');
    summaryPreview.append(summaryHeading,
      summaryStatus,summarySections,transcriptPanel,retrySummary,skipSummary);
    if (policy?.summary !== 'hidden') {
      const microphone = element("section", "card report-media-section");
      const guide = RoundStore.summaryFramework(activity);
      microphone.append(element('h2','',guide.title));
      if (allowed('audio')) {
        microphone.append(element('p','report-guide','现场录音或填写文字总结，任选一项。'));
        const recorderBox = element('div','report-recorder');
        const state = element('div','report-record-display');
        state.append(recordingState,timer);
        const controls = element('div','recording-actions');
        controls.append(record,pause,finish);
        recorderBox.append(state,controls,recordingFeedback,audioItems);
        if (!hasMicrophone) recordingFeedback.textContent = '当前页面无法使用麦克风，可以填写文字总结。';
        const framework = element('div','report-record-framework');
        const headings = element('ol');
        headings.replaceChildren(...guide.parts.map(part => element('li','',part)));
        framework.append(element('h3','','录音框架'),headings);
        microphone.append(recorderBox,framework,summaryPreview);
      }
      const notes = element('textarea');
      notes.name='notes'; notes.maxLength=2000; notes.rows=4;
      notes.placeholder='填写文字总结';
      notes.setAttribute('aria-label','文字总结');
      microphone.append(notes);
      panel.append(microphone);
    } else {
      const notes = element('input');
      notes.type='hidden'; notes.name='notes';
      panel.append(notes);
    }
    if (kinds.length) {
      const attachments = element("section", "card report-media-section");
      const limit = kinds.length === 2 ? '照片和视频合计最多 9 个，单个视频不超过 15 秒。'
        : kinds[0] === 'image' ? '最多 9 张照片。' : '最多 9 个视频，单个视频不超过 15 秒。';
      attachments.append(element('h2','','现场材料'));
      if (policy?.visualRequired && kinds.length === 2) attachments.append(element('p','report-guide','照片或视频至少一项'));
      attachments.append(sources, element('p','muted media-hint',limit), items, feedback);
      panel.append(attachments);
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
    let currentAudio, previewController, memo;
    function clearSummary(audio) {
      previewController?.abort();
      previewController = undefined;
      currentAudio = audio;
      memo = undefined;
      summaryPreview.hidden = true;
      summarySections.replaceChildren();
      transcriptBody.textContent = '';
      transcriptPanel.hidden = true;
      retrySummary.hidden = skipSummary.hidden = true;
    }
    function renderSummary(sections) {
      summarySections.replaceChildren(...sections.map(({ heading, content }) => {
        const section = element('div');
        section.append(element('dt','',heading),element('dd','',content));
        return section;
      }));
    }
    function showDraftMemo() {
      if (currentAudio || !allowed('audio') || !savedRecordingMemo) return;
      clearSummary(undefined);
      const saved=savedRecordingMemo();
      if (!saved) return;
      summaryPreview.hidden=false;
      summaryHeading.textContent=RoundStore.summaryFramework(activity).title+' · 已暂存';
      summaryStatus.textContent=saved.text ? '已恢复暂存的录音总结。' : '已恢复暂存的转写原文。';
      const sections=RoundStore.summarySections(activity,saved.text);
      renderSummary(sections || (saved.text ? [{heading:'总结正文',content:saved.text}] : []));
      transcriptBody.textContent=saved.transcript;
      transcriptPanel.hidden=!saved.transcript;
    }
    async function generate(audio) {
      clearSummary(audio);
      summaryHeading.textContent = RoundStore.summaryFramework(activity).title+' · 按录音框架自动生成';
      if (!previewRecording) return;
      const controller = new AbortController();
      previewController = controller;
      summaryPreview.hidden = false;
      summaryStatus.textContent = '正在转写录音并生成总结…';
      skipSummary.hidden = false;
      update();
      try {
        const result = await previewRecording(audio.blob, controller.signal);
        if (destroyed || previewController !== controller || currentAudio !== audio) return;
        const transcript = String(result.transcript || '').trim();
        if (!transcript) throw new Error('没有转写出文字。');
        const sections = RoundStore.summarySections(activity, result.summary);
        const content = sections ? result.summary : '';
        memo = { transcript, text: content, status: 'draft' };
        transcriptBody.textContent = transcript;
        transcriptPanel.hidden = false;
        renderSummary(sections || []);
        summaryStatus.textContent = sections ? 'AI 草稿，请核对原文后提交。'
          : result.summaryStatus === 'unavailable' ? '转写已完成，AI 总结服务尚未配置。'
            : '转写已完成，但总结生成失败。可重试或填写文字总结。';
        retrySummary.hidden = Boolean(sections) || result.summaryStatus === 'unavailable';
      } catch (error) {
        if (destroyed || previewController !== controller) return;
        summaryStatus.textContent = (error.message || '生成失败。') + ' 录音仍可回听、暂存和提交。';
        retrySummary.hidden = false;
      } finally {
        if (previewController === controller) {
          previewController = undefined;
          skipSummary.hidden = true;
          update();
        }
      }
    }
    retrySummary.onclick = () => { if (currentAudio && !previewController) void generate(currentAudio); };
    skipSummary.onclick = () => {
      const audio = currentAudio;
      clearSummary(audio);
      summaryPreview.hidden = false;
      summaryStatus.textContent = '已跳过预览，提交后将由后台继续处理。';
      retrySummary.hidden = false;
      update();
    };

    function update() {
      if (destroyed) return;
      for (const input of pickers) input.disabled = saving || Boolean(fileQueue);
      pause.hidden = !recorder || stopping || typeof recorder.pause !== 'function';
      record.hidden = Boolean(recorder);
      record.disabled = !hasMicrophone || saving || requestPending || stopping;
      record.textContent = requestPending ? "等待麦克风权限…" : currentAudio ? "重新录音" : "开始录音";
      finish.hidden = !recorder;
      finish.disabled = stopping;
      const hasRecording = drafts.some(draft => draft.type.startsWith('audio/'));
      const status = stopping ? '正在保存录音…' : recorder?.state === 'paused' ? '已暂停'
        : recorder ? '录音中…' : hasRecording ? '录音已结束' : '未开始录音';
      if (recordingState.textContent !== status) recordingState.textContent = status;
      recordingState.classList.toggle('is-recording', recorder?.state === 'recording');
      if (!recorder && !hasRecording) timer.textContent = '00:00';
      const sceneCards = [], recordings = [];
      drafts.forEach((draft, index) => {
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
          if (draft === currentAudio) {clearSummary(undefined);showDraftMemo();}
          update();
        };
        const category = draft.type.split("/")[0];
        if (category === 'audio') {
          if (!previews.has(draft)) previews.set(draft, URL.createObjectURL(draft.blob));
          const playback = element('audio');
          playback.controls = true;
          playback.preload = 'metadata';
          playback.src = previews.get(draft);
          item.append(playback);
          recordings.push(item);
        } else {
          const visual = element("span", "report-draft-visual", category === 'image' ? '图片' : '视频');
          if (category === "video") visual.textContent = "视频 · " + Number(draft.duration.toFixed(1)) + " 秒";
          if (category === "image") {
            if (!previews.has(draft)) previews.set(draft, URL.createObjectURL(draft.blob));
            const image = element("img");
            image.alt = "";
            image.onerror = () => image.remove();
            image.src = previews.get(draft);
            visual.append(image);
          }
          item.append(visual);
          sceneCards.push(item);
        }
        name.title = name.textContent;
        item.append(name, remove);
      });
      items.replaceChildren(...sceneCards);
      audioItems.replaceChildren(...recordings);
      onChange?.({ count: drafts.length, recording: Boolean(recorder), busy: Boolean(fileQueue || requestPending || stopping || saving || previewController) });
    }

    for (const picker of pickers) picker.onchange = () => {
      const selected = Array.from(picker.files || []);
      picker.value = "";
      if (!selected.length || destroyed || saving) return;
      feedback.textContent = "正在检查附件…";
      fileQueue = (async () => {
        const errors = [];
        for (const file of selected) {
          try {
            const prepared = await prepareFile(file);
            if(!allowed(prepared.type.split('/')[0]))throw new Error('此类材料已关闭。');
            if (destroyed) return;
            const kind = picker.accept.split('/')[0];
            if (prepared.type.split('/')[0] !== kind) throw new Error(kind === 'image' ? '请选择照片。' : '请选择视频。');
            if ([...existing(),...drafts].filter(x=>!x.type.startsWith('audio/')).length >= 9)
              throw new Error('图片和视频合计最多 9 个。');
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

    finish.onclick = () => {
      if (!recorder || stopping) return;
      stopping = true;
      if (recorder.state !== "inactive") recorder.stop();
      update();
    };

    record.onclick = async () => {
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
          failure = "录音中断，请重新录音或填写文字总结。";
          if (active.state !== "inactive") active.stop();
        };
        active.onstop = () => {
          stopTracks(stream);
          if (destroyed) return;
          clearInterval(ticker);tick();segment=0;recorder = null;
          stopping = false;
          if (failure) {
            recordingFeedback.textContent = failure;
          } else if (bytes) {
            // 只保留主类型，避免 audio/webm;codecs=opus 这类带参数的类型影响服务端校验。
            const type = (active.mimeType || chunks[0].type || "audio/webm").split(";")[0].trim();
            const blob = new Blob(chunks, { type });
            const audio = { name: recordingName(type), type, blob };
            const previous = currentAudio;
            if (previous) {
              const url = previews.get(previous);
              if (url) URL.revokeObjectURL(url);
              previews.delete(previous);
              const index = drafts.indexOf(previous);
              if (index >= 0) drafts.splice(index, 1);
            }
            drafts.push(audio);
            recordingFeedback.textContent = previewRecording ? '录音已保留，可以回听。' :
              transcriptionConfigured ? '上报保存后，系统会转写录音并尝试生成总结。'
              : '上报时会一并保存录音。当前转写服务待接入。';
            void generate(audio);
          } else {
            recordingFeedback.textContent = "录音没有内容，请重新录音。";
          }
          update();
        };
        active.start(500);
        recorder = active;
        elapsed=0;segment=Date.now();pause.textContent='暂停';tick();ticker=setInterval(tick,500);
      } catch (error) {
        if (stream) stopTracks(stream);
        if (!destroyed) recordingFeedback.textContent = microphoneError(error);
      } finally {
        requestPending = false;
        update();
      }
    };

    showDraftMemo();
    queueMicrotask(update);

    return {
      refreshDraftMemo:showDraftMemo,
      pendingFiles:()=>drafts.map(({type})=>({type})),
      recordingMemo:()=>memo,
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
            const uploaded = await uploadRemote(records, () => destroyed, { deptId: uploadDept, teacherId, recordId,capture:!allowAlbum, onProgress: progress => {
              if (destroyed) return;
              if (progress.phase === "hashing") feedback.textContent = "正在读取材料…";
              else if (progress.phase === "saving") feedback.textContent = "上传完成，正在保存…";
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
        clearInterval(ticker);
        destroyed = true;
        previewController?.abort();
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
