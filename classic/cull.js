"use strict";

const $ = (id) => document.getElementById(id);
let batchId, manifest, decisions, activeGroup, selected = [];
let polling, generation = 0, saving = false;
let pickerImport, pickerProgress, batchStatus;
const extensionId = "ijgfobnnkhaahagakelhcipaoaahgcho";
const undo = [];
const positions = new Map();
const displayedFiles = new Map();
const labels = {undecided: "Undecided", keep: "Keep", discard: "Propose discard", flag: "Flag"};

async function api(path, data) {
  const response = await fetch(path, data === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request failed.");
  return result;
}

function status(message = "") {
  $("status").textContent = message;
}

function element(tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function action(button, task) {
  button.addEventListener("click", () => Promise.resolve().then(task).catch((error) => status(error.message)));
}

function show(id) {
  for (const section of ["setup", "progress", "review"]) $(section).hidden = section !== id;
}

function reset() {
  pickerImport?.abort();
  generation++;
  clearTimeout(polling);
  batchId = undefined;
  history.replaceState(null, "", location.pathname);
  show("setup");
  status();
  reloadHistory().catch((error) => status(error.message));
}

async function reloadHistory() {
  const batches = await api("/api/cull/batches");
  $("history").replaceChildren(new Option("Open a saved batch", ""));
  for (const batch of batches) $("history").add(new Option(batch.label, batch.id));
}

async function openBatch(id) {
  const request = ++generation;
  clearTimeout(polling);
  batchId = id;
  pickerProgress = undefined;
  history.replaceState(null, "", "?batch=" + id);
  undo.length = 0;
  positions.clear();
  displayedFiles.clear();
  status();
  show("progress");
  $("stage").textContent = "Opening batch…";
  await refresh(request);
}

async function refresh(request) {
  const result = await api("/api/cull/" + batchId);
  if (request !== generation) return;
  batchStatus = result.status;
  if (result.status === "ready") {
    ({manifest, decisions} = result);
    renderReview();
    $("local-trash").hidden = !result.localTrashEnabled || manifest.source !== "local";
    $("local-restore").hidden = $("local-trash").hidden;
    show("review");
    return;
  }
  const receiving = result.status === "receiving";
  const running = result.status === "running";
  const active = running || receiving;
  const total = receiving ? pickerProgress?.total || result.total : result.total;
  const imported = Math.max(result.done || 0, pickerProgress?.imported || 0);
  const skipped = pickerProgress?.skipped || 0;
  const showDownloads = receiving && result.stage === "download";
  const importStage = showDownloads
    ? `Imported ${imported} of ${total} photos${skipped ? ` · ${skipped} skipped` : ""}`
    : result.stage === "listing" ? "Confirming your Google Photos selection…"
      : "Choose photos in Google Photos and click Done.";
  $("stage").textContent = result.error || (receiving ? importStage : running
    ? `Analyzed ${result.done || 0} of ${result.total || "…"} files` : `Batch ${result.status}`);
  $("meter").hidden = !(running || showDownloads);
  if (total) {
    $("meter").max = total;
    $("meter").value = receiving ? imported + skipped : result.done || 0;
  } else $("meter").removeAttribute("value");
  $("cancel").hidden = !(running || receiving && pickerImport);
  $("cancel").disabled = false;
  $("resume").hidden = running || receiving && (pickerImport || !imported);
  $("resume").textContent = receiving ? "Analyze imported photos" : "Resume";
  $("issues").replaceChildren(...(result.issues || []).map((f) => element("li", `${f.name} · ${f.reason}`)));
  if (active) polling = setTimeout(() => refresh(request).catch((error) => status(error.message)), 800);
}

const imageURL = (id, x = .5, y = .5) => "/api/cull/" + batchId +
  ($("zoom").value === "native" ? `/crop/${id}?x=${x}&y=${y}` : "/preview/" + id);
const primary = (unit) => unit.files.find((file) => file.id === unit.primary);
const units = new Map();

function renderReview() {
  units.clear();
  for (const unit of manifest.units) units.set(unit.id, unit);
  $("summary").textContent = `${units.size} review units · ${manifest.fileCount} files`;
  $("filter").replaceChildren(new Option("All groups", ""));
  const types = [...new Set(manifest.groups.map((g) => g.type))];
  for (const type of types) {
    const count = manifest.groups.filter((g) => g.type === type).length;
    $("filter").add(new Option(`${type} (${count})`, type));
  }
  $("skipped").hidden = !manifest.skipped.length;
  $("skipped").querySelector("ul").replaceChildren(...manifest.skipped.map((f) => element("li", `${f.name} · ${f.reason}`)));
  $("default-count").value = decisions.defaultCount;
  $("cloud-trash").hidden = manifest.source !== "library";
  $("undo").disabled = true;
  selectGroup(manifest.groups[0]);
}

function selectGroup(group) {
  activeGroup = group;
  selected = group.members.slice(0, 2);
  $("group-name").textContent = group.type;
  $("evidence").textContent = group.reason;
  positions.clear();
  renderQueue();
  renderGroup();
}

function renderQueue() {
  $("queue").replaceChildren();
  manifest.groups.forEach((group, i) => {
    if ($("filter").value && group.type !== $("filter").value) return;
    const reviewed = group.members.filter((id) => decisions.choices[id] && decisions.choices[id] !== "undecided").length;
    const button = element("button", `${i + 1}. ${group.type} · ${reviewed}/${group.members.length}`);
    button.type = "button";
    button.setAttribute("aria-current", group === activeGroup ? "true" : "false");
    button.onclick = () => selectGroup(group);
    const li = element("li");
    li.append(button);
    $("queue").append(li);
  });
}

function suggestKeepers() {
  const count = decisions.counts[activeGroup.id] || decisions.defaultCount;
  const chosen = activeGroup.members.filter((id) => decisions.choices[id] === "keep");
  if (activeGroup.members.length === 1 || activeGroup.type === "Needs review") return new Set(chosen);
  const open = activeGroup.members.filter((id) => !decisions.choices[id] || decisions.choices[id] === "undecided");
  return new Set([...chosen, ...open.slice(0, Math.max(0, count - chosen.length))]);
}

function renderGroup() {
  $("group-count").value = decisions.counts[activeGroup.id] || "";
  $("film").replaceChildren();
  $("panels").replaceChildren();
  const suggested = suggestKeepers();
  activeGroup.members.forEach((id) => {
    const file = primary(units.get(id));
    const button = element("button");
    button.type = "button";
    button.setAttribute("aria-label", "Compare " + file.name);
    button.setAttribute("aria-pressed", String(selected.includes(id)));
    const preview = element("img");
    preview.alt = "";
    preview.loading = "lazy";
    preview.src = `/api/cull/${batchId}/preview/${file.id}`;
    button.append(preview, element("span", file.name));
    button.onclick = () => {
      if (selected.includes(id)) {
        if (selected.length <= Math.min(2, activeGroup.members.length)) return;
        selected = selected.filter((member) => member !== id);
      } else {
        selected = selected.length === 4 ? [selected[0], ...selected.slice(2), id] : [...selected, id];
      }
      renderGroup();
      [...$("film").children].find((node) => node.getAttribute("aria-label") === "Compare " + file.name)?.focus();
    };
    $("film").append(button);
  });
  for (const id of selected) {
    const unit = units.get(id);
    const file = unit.files.find((record) => record.id === displayedFiles.get(id)) || primary(unit);
    const panel = element("article");
    panel.className = "panel";
    const viewer = element("div");
    viewer.className = "viewer";
    const image = element("img");
    image.alt = file.name;
    const native = $("zoom").value === "native";
    const fallback = `/api/cull/${batchId}/preview/${file.id}`;
    const setCrop = () => {
      const position = positions.get(id) || [.5, .5];
      image.src = imageURL(file.id, ...position);
    };
    setCrop();
    if (native) viewer.classList.add("native");
    image.onerror = () => {
      image.onerror = null;
      image.src = fallback;
      status("Native crop unavailable for " + file.name);
    };
    image.onclick = (event) => {
      if (!native) return;
      const bounds = image.getBoundingClientRect();
      const current = positions.get(id) || [.5, .5];
      const delta = [event.clientX - bounds.left, event.clientY - bounds.top];
      const next = delta.map((value, axis) => {
        const displayed = axis === 0 ? bounds.width : bounds.height;
        return Math.max(0, Math.min(1, current[axis] + (value / displayed - .5) * Math.min(1, 768 / file.size[axis])));
      });
      for (const member of $("linked").checked ? selected : [id]) positions.set(member, next);
      renderGroup();
    };
    viewer.append(image);
    const details = element("div");
    details.className = "details";
    details.append(element("strong", file.name),
      element("small", [file.size.join(" × "), file.capture, file.previewKind, id.slice(0, 8)].filter(Boolean).join(" · ")),
      element("small", `Estimated detail ${file.focus} · Clipped tones ${(100 * file.clipping).toFixed(1)}%`));
    if (unit.files.length > 1) {
      const member = element("select");
      member.setAttribute("aria-label", "Preview member of " + unit.files[0].name);
      for (const file of unit.files) member.add(new Option(file.name, file.id));
      member.value = file.id;
      member.onchange = () => {
        displayedFiles.set(id, member.value);
        renderGroup();
      };
      details.append(member);
    }
    if (unit.pairReview) details.append(element("small", unit.pairReview));
    if (suggested.has(id) && decisions.choices[id] !== "keep") details.append(element("small", "Suggested keeper"));
    const decision = element("select");
    decision.setAttribute("aria-label", "Decision for " + file.name);
    for (const [value, label] of Object.entries(labels)) decision.add(new Option(label, value));
    decision.value = decisions.choices[id] || "undecided";
    decision.onchange = () => persist({choices: {...decisions.choices, [id]: decision.value}});
    if (file.faces?.length) {
      const states = file.faces.map((face, i) => {
        const eye = face.eyes_open;
        const label = typeof eye !== "number" ? "eyes unjudgeable" : eye < 4 ? "eyes may be closed" : "eyes visible";
        return `Face ${i + 1} ${label}`;
      });
      const faces = element("select");
      faces.setAttribute("aria-label", "Face crop for " + file.name);
      faces.add(new Option("Focus on a face", ""));
      states.forEach((state, i) => faces.add(new Option(state, String(i))));
      faces.onchange = () => {
        if (faces.value === "") return;
        const [left, top, right, bottom] = file.faces[Number(faces.value)].box;
        const point = [(left + right) / 2, (top + bottom) / 2];
        for (const member of $("linked").checked ? selected : [id]) positions.set(member, point);
        $("zoom").value = "native";
        renderGroup();
      };
      details.append(faces);

    }
    details.append(decision);
    const note = element("input");
    note.placeholder = "Decision note";
    note.maxLength = 1000;
    note.setAttribute("aria-label", "Decision note for " + file.name);
    note.value = decisions.notes?.[id] || "";
    note.onchange = () => persist({notes: {...decisions.notes, [id]: note.value}});
    details.append(note);
    if (activeGroup.members.length > 1) {
      const remove = element("button", "Remove from group");
      remove.type = "button";
      remove.onclick = () => persist({splits: {...decisions.splits,
        [activeGroup.id]: [...(decisions.splits?.[activeGroup.id] || []), id]}});
      details.append(remove);
    }
    if (file.cloud) {
      const link = element("input");
      link.placeholder = "Paste a Google Photos single-photo link";
      link.className = "photo-link";
      link.setAttribute("aria-label", "Google Photos link for " + file.name);
      link.value = decisions.links?.[id] || file.cloud.url || "";
      link.onchange = () => persist({links: {...decisions.links, [id]: link.value.trim()}});
      details.append(link);
    }
    panel.append(viewer, details);
    $("panels").append(panel);
  }
}

async function persist(changes, isUndo = false) {
  if (saving) return;
  saving = true;
  const previous = decisions;
  const currentBatch = batchId;
  try {
    const result = await api(`/api/cull/${batchId}/decisions`, {...previous, ...changes, version: previous.version});
    if (batchId !== currentBatch) return;
    decisions = result;
    if (changes.splits) {
      const key = activeGroup.id;
      const updated = await api(`/api/cull/${currentBatch}`);
      if (batchId !== currentBatch) return;
      manifest = updated.manifest;
      const replacement = manifest.groups.find((group) => group.id === key);
      if (replacement) selectGroup(replacement);
      else renderReview();
    }
    if (isUndo) undo.pop();
    else undo.push(previous);
    $("undo").disabled = undo.length === 0;
    status("Decisions saved.");
  } catch (error) {
    status(error.message);
  } finally {
    saving = false;
    if (batchId === currentBatch) {
      $("default-count").value = decisions.defaultCount;
      renderQueue();
      renderGroup();
    }
  }
}

$("start").addEventListener("change", () => {
  const picker = new FormData($("start")).get("source") === "google";
  $("folder-fields").hidden = picker;
  $("picker-fields").hidden = !picker;
  $("start-submit").textContent = picker ? "Choose Google Photos" : "Analyze photos";
});
$("start").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const type = form.get("source");
    const folder = $("folder").value.trim().replace(/\/$/, "") || "/";
    const files = $("files").value.split("\n").map((line) => line.trim()).filter(Boolean)
      .map((line) => line.startsWith("/") ? line : folder + "/" + line);
    const rankOnly = form.get("mode") === "rank";
    if (type === "google") {
      const controller = new AbortController();
      pickerImport = controller;
      const {startPickerImport} = await import("/classic/cull-api.js");
      const warning = await startPickerImport({rankOnly}, extensionId, {
        signal: controller.signal,
        onBatch: openBatch,
        onProgress: (progress) => { pickerProgress = progress; },
      });
      if (warning) status(warning);
    } else {
      const result = await api("/api/cull/batches", {
        type, rankOnly, folder: $("folder").value.trim(), files, recursive: $("recursive").checked,
      });
      await openBatch(result.id);
    }
  } catch (error) {
    if (!pickerImport?.signal.aborted) status(error.message);
  } finally {
    pickerImport = undefined;
    button.disabled = false;
  }
});
action($("choose"), async () => {
  const result = await api("/api/pick", {prompt: "Choose a folder of photos to cull"});
  if (result.path) $("folder").value = result.path;
});
action($("new"), reset);
action($("cancel"), async () => {
  $("cancel").disabled = true;
  if (pickerImport) {
    pickerImport.abort();
    return;
  }
  await api(`/api/cull/${batchId}/cancel`, {});
});
action($("resume"), async () => {
  await api(`/api/cull/${batchId}/${batchStatus === "receiving" ? "library-finish" : "resume"}`, {});
  await refresh(generation);
});
action($("undo"), () => persist(undo.at(-1), true));
action($("export"), async () => {
  const result = await api(`/api/cull/${batchId}/export`);
  const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], {type: "application/json"}));
  const a = element("a");
  a.href = url;
  a.download = "photo-review-" + batchId.slice(0, 8) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("history").onchange = () => {
  if ($("history").value) openBatch($("history").value).catch((error) => status(error.message));
};
$("filter").onchange = () => {
  const group = manifest.groups.find((g) => !$("filter").value || g.type === $("filter").value);
  selectGroup(group);
};
$("zoom").onchange = renderGroup;
$("default-count").onchange = () => persist({defaultCount: Math.max(1, Number($("default-count").value))});
$("group-count").onchange = () => {
  const counts = {...decisions.counts};
  if ($("group-count").value) counts[activeGroup.id] = Math.max(1, Number($("group-count").value));
  else delete counts[activeGroup.id];
  persist({counts});
};
const saved = new URLSearchParams(location.search).get("batch");
if (saved) openBatch(saved).catch((error) => status(error.message));
else reloadHistory().catch((error) => status(error.message));

let cloudPlan, cloudPort, cloudBatch;
let cloudBusy = false;
const cloudRows = new Map();
const cloudButton = $("cloud-start");
const cloudStatus = $("cloud-status");
const cloudDialog = $("cloud-approval");

function updateCloudButton() {
  cloudButton.disabled = cloudBusy || ![...cloudRows.values()].some(({checkbox}) => checkbox.checked && !checkbox.disabled);
  for (const {retry} of cloudRows.values()) retry.disabled = cloudBusy;
}

function closeCloudPort() {
  const port = cloudPort;
  cloudPort = undefined;
  cloudBusy = false;
  port?.disconnect();
  updateCloudButton();
}

action($("cloud-trash"), async () => {
  if (saving) return;
  const batch = batchId;
  const {canRetryTrash, trashJournalLabel} = await import("/classic/cull-api.js");
  const result = await api(`/api/cull/${batch}/cloud-plan`, {version: decisions.version});
  if (batch !== batchId || cloudDialog.open) return;
  cloudBatch = batch;
  cloudPlan = result;
  cloudRows.clear();
  $("cloud-list").replaceChildren();
  const journal = JSON.parse(localStorage.getItem("photo-sorter-cloud-" + batch) || "{}");
  for (const item of result.items) {
    const photo = primary(units.get(item.key));
    const image = element("img");
    image.alt = "";
    image.src = `/api/cull/${batch}/preview/${photo.id}`;
    const li = element("li");
    const label = element("label");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = !journal[item.key];
    checkbox.disabled = !!journal[item.key];
    checkbox.addEventListener("change", updateCloudButton);
    const state = element("span", trashJournalLabel(journal[item.key]) || "");
    const retry = element("button", "Retry");
    retry.type = "button";
    retry.hidden = !canRetryTrash(journal[item.key]);
    retry.setAttribute("aria-label", `Retry Trash for ${item.filename}`);
    action(retry, () => moveCloud(item.key));
    label.append(checkbox, item.filename, state);
    li.append(image, label, retry);
    cloudRows.set(item.key, {checkbox, state, retry});
    $("cloud-list").append(li);
  }
  cloudStatus.textContent = "";
  updateCloudButton();
  cloudDialog.showModal();
});
action($("cloud-close"), () => cloudDialog.close());
cloudDialog.addEventListener("close", closeCloudPort);

action(cloudButton, () => moveCloud());
async function moveCloud(retryKey) {
  if (cloudBusy || !retryKey && cloudButton.disabled) return;
  if (!window.chrome?.runtime?.connect) {
    cloudStatus.textContent = "Open ShutterWinn in Chrome with the updated extension enabled.";
    return;
  }
  cloudBusy = true;
  updateCloudButton();
  const plan = cloudPlan;
  try {
    const {canRetryTrash, recordTrashProgress} = await import("/classic/cull-api.js");
    const current = await api(`/api/cull/${cloudBatch}/cloud-plan`, {version: plan.version});
    if (!cloudDialog.open || cloudPlan !== plan) return;
    if (JSON.stringify(current) !== JSON.stringify(plan)) throw new Error("The review changed. Open a new review.");
    const journalKey = "photo-sorter-cloud-" + cloudBatch;
    const journal = JSON.parse(localStorage.getItem(journalKey) || "{}");
    const items = retryKey
      ? current.items.filter(({key}) => key === retryKey && canRetryTrash(journal[key]))
      : current.items.filter(({key}) => !journal[key] && cloudRows.get(key).checkbox.checked);
    if (!items.length) throw new Error("Choose a photo with an available Trash action.");
    const port = chrome.runtime.connect(extensionId, {name: "shutterwinn-library"});
    cloudPort = port;
    cloudStatus.textContent = "Connecting to the Google Photos account used for this batch…";
    const handshake = setTimeout(() => {
      if (cloudPort !== port) return;
      closeCloudPort();
      cloudStatus.textContent = "Reload the updated ShutterWinn extension in Chrome.";
    }, 5000);
    port.onMessage.addListener((message) => {
      clearTimeout(handshake);
      if (cloudPort !== port) return;
      if (message.type === "progress") {
        cloudStatus.textContent = retryKey ? "Checking the photo in Google Photos…" : "Moving the selected photos to Google Photos Trash…";
        const {checkbox, state, retry} = cloudRows.get(message.key);
        const label = recordTrashProgress(journal, message);
        state.textContent = label ? " · " + label : "";
        checkbox.disabled = message.state !== "skipped";
        if (checkbox.disabled) checkbox.checked = false;
        retry.hidden = !canRetryTrash(journal[message.key]);
        localStorage.setItem(journalKey, JSON.stringify(journal));
      } else if (message.type === "complete" || message.type === "error") {
        cloudStatus.textContent = message.message || "Check each photo’s Trash result.";
        closeCloudPort();
      }
    });
    port.onDisconnect.addListener(() => {
      clearTimeout(handshake);
      if (cloudPort !== port) return;
      const detail = chrome.runtime.lastError?.message;
      cloudPort = undefined;
      cloudBusy = false;
      updateCloudButton();
      cloudStatus.textContent = detail ? "Reload the updated ShutterWinn extension in Chrome." :
        "The extension disconnected. Check Google Photos Trash for the last photo.";
    });
    port.postMessage({action: retryKey ? "retryTrashLibrary" : "trashLibrary", items});
  } catch (error) {
    if (cloudPlan !== plan || !cloudDialog.open) return;
    closeCloudPort();
    cloudStatus.textContent = error.message;
  }
}

setInterval(() => {
  try { cloudPort?.postMessage({action: "keepAlive"}); } catch {
    // The disconnect listener handles a closed port.
  }
}, 15000);

let localPlan, localVersion;
function localProblem(error) {
  $("local-status").textContent = error.message;
}

action($("local-trash"), async () => {
  if (saving) return;
  localVersion = decisions.version;
  localPlan = await api(`/api/cull/${batchId}/local-plan`, {version: localVersion});
  $("local-title").textContent = "Review macOS Trash";
  $("local-list").replaceChildren();
  $("local-start").hidden = false;
  $("local-start").disabled = false;
  $("local-all").hidden = true;
  $("local-status").textContent = "";
  for (const unit of localPlan.items) {
    const row = element("li");
    const label = element("label", unit.files.map((file) => file.name).join(" + "));
    const check = element("input");
    check.type = "checkbox";
    check.checked = !unit.singleton;
    check.dataset.unit = unit.id;
    label.prepend(check);
    row.append(label);
    for (const file of unit.files) row.append(element("small", file.path + " · " + file.bytes.toLocaleString() + " bytes"));
    row.append(element("small", unit.singleton ? "Check to confirm this is the sole frame." : "Keep " + unit.keepers.join(", ")));
    $("local-list").append(row);
  }
  $("local-approval").showModal();
});

function renderRecovery(result) {
  $("local-title").textContent = "macOS Trash and recovery";
  $("local-list").replaceChildren();
  $("local-start").hidden = true;
  $("local-all").hidden = !Object.keys(result).length;
  $("local-status").textContent = Object.keys(result).length ? "" : "This batch has no Trash attempts.";
  for (const [id, unit] of Object.entries(result)) {
    const row = element("li", unit.state);
    for (const file of unit.files) {
      row.append(element("small", file.original));
      if (file.recoveryError) row.append(element("small", file.recoveryError));
    }
    if (unit.error) row.append(element("small", unit.error));
    if (unit.files.some((file) => file.trash && !file.restored)) {
      const button = element("button", "Restore item");
      button.type = "button";
      button.onclick = () => restoreLocal(id).catch(localProblem);
      row.append(button);
      if (unit.files.some((file) => file.recoveryError)) {
        const other = element("button", "Restore to another folder");
        other.type = "button";
        other.onclick = async () => {
          try {
            const result = await api("/api/pick", {prompt: "Choose the restore folder"});
            if (result.path) await restoreLocal(id, result.path);
          } catch (error) {
            localProblem(error);
          }
        };
        row.append(other);
      }
    }
    $("local-list").append(row);
  }
}

async function restoreLocal(id, folder) {
  renderRecovery(await api(`/api/cull/${batchId}/restore`, {id, folder}));
}

action($("local-start"), async () => {
  const button = $("local-start");
  button.disabled = true;
  const selected = [...$("local-list").querySelectorAll("input:checked")].map((item) => item.dataset.unit);
  try {
    const result = await api(`/api/cull/${batchId}/local-trash`, {
      token: localPlan.token, version: localVersion, selected,
      singletons: localPlan.items.filter((unit) => unit.singleton && selected.includes(unit.id)).map((unit) => unit.id),
    });
    renderRecovery(result);
  } catch (error) {
    localProblem(error);
  } finally {
    button.disabled = false;
  }
});
action($("local-restore"), async () => {
  renderRecovery(await api(`/api/cull/${batchId}/local-trash`));
  $("local-approval").showModal();
});
action($("local-all"), () => restoreLocal().catch(localProblem));
action($("local-close"), () => $("local-approval").close());

action($("packet"), async () => {
  const result = await fetch(`/api/cull/${batchId}/agent-packet`, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({frames: selected}),
  });
  if (!result.ok) throw new Error((await result.json()).error || "Could not create a review packet.");
  const url = URL.createObjectURL(await result.blob());
  const link = element("a");
  link.href = url;
  link.download = "photo-agent-review.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
