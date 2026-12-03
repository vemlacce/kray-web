"use strict";

const MAX_SIDE = 16_384;
const MAX_AREA = 50_000_000;
const $ = id => document.getElementById(id);
const widthInput = $("width");
const heightInput = $("height");
const frame = $("photo-frame");
const stage = $("stage");
const preview = $("preview");
const aspect = $("aspect");
const handles = [...frame.querySelectorAll(".handle")];
const presets = [...document.querySelectorAll("[data-preset]")];

let source = null;
let size = null;
let typingStart = null;
let lastDownloaded = null;
let back = [];
let forward = [];
let drag = null;
let loadSequence = 0;
let viewport = { width: 0, height: 0 };
let painting = false;
let exporting = false;
let noticeTimer;

const equal = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height;
const dimensions = value => `${value.width} × ${value.height}`;

function valid(width, height) {
    return Number.isInteger(width) && Number.isInteger(height) &&
        width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE &&
        width * height <= MAX_AREA;
}

function fit(width, height, requestedScale = 1) {
    const maximumScale = Math.min(MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_AREA / (width * height)));
    const scale = Math.min(Math.max(0, requestedScale), maximumScale);
    const scaledWidth = Math.max(1, width * scale);
    const scaledHeight = Math.max(1, height * scale);
    const rounded = { width: Math.round(scaledWidth), height: Math.round(scaledHeight) };
    if (valid(rounded.width, rounded.height)) return rounded;
    return { width: Math.floor(scaledWidth), height: Math.floor(scaledHeight) };
}

function closestInAspect(basis, target) {
    const { width, height } = basis;
    const scale = (target.width * width + target.height * height) / (width ** 2 + height ** 2);
    return fit(width, height, scale);
}

function resized(basis, x, y, dx, dy, locked) {
    const { width, height } = basis;
    if (locked) {
        const weight = (x ? width ** 2 : 0) + (y ? height ** 2 : 0);
        const change = ((x ? dx * width : 0) + (y ? dy * height : 0)) / weight;
        return fit(width, height, 1 + change);
    }

    const limit = (value, max) => Math.min(Math.max(Math.round(value), 1), max);
    if (!y) return { width: limit(width + dx, Math.min(MAX_SIDE, Math.floor(MAX_AREA / height))), height };
    if (!x) return { width, height: limit(height + dy, Math.min(MAX_SIDE, Math.floor(MAX_AREA / width))) };
    return fit(limit(width + dx, MAX_SIDE), limit(height + dy, MAX_SIDE));
}

function outputDraft() {
    if (!/^\d+$/.test(widthInput.value.trim()) || !/^\d+$/.test(heightInput.value.trim())) return null;
    const width = Number(widthInput.value);
    const height = Number(heightInput.value);
    return valid(width, height) ? { width, height } : null;
}

function suggestion() {
    const target = outputDraft();
    if (!target || !typingStart || !aspect.checked) return null;
    const next = closestInAspect(typingStart, target);
    return equal(next, target) ? null : next;
}

function syncFields() {
    if (!size) return;
    widthInput.value = String(size.width);
    heightInput.value = String(size.height);
}

function record(previous) {
    if (equal(previous, size)) return;
    back.push(previous);
    forward = [];
}

function finishTyping() {
    if (!typingStart) return;
    const previous = typingStart;
    typingStart = null;
    syncFields();
    record(previous);
}

function setSize(next) {
    if (!size || !next || drag || exporting) return;
    finishTyping();
    const previous = size;
    size = next;
    record(previous);
    syncFields();
    update();
    announce();
}

function onType() {
    if (!size) return;
    typingStart ??= size;
    size = outputDraft() ?? size;
    update();
}

function undo() {
    if (!size || drag || exporting) return;
    if (equal(typingStart, size) && !outputDraft()) {
        typingStart = null;
    } else {
        finishTyping();
        if (back.length) {
            forward.push(size);
            size = back.pop();
        }
    }
    syncFields();
    update();
    announce();
}

function redo() {
    if (!forward.length || typingStart || drag || exporting) return;
    back.push(size);
    size = forward.pop();
    syncFields();
    update();
    announce();
}

function screenSize() {
    const ratio = window.devicePixelRatio || 1;
    return fit(Math.round(screen.width * ratio), Math.round(screen.height * ratio));
}

function update() {
    const loaded = !!source;
    const invalid = loaded && !outputDraft();
    const proposed = suggestion();
    const busy = exporting || !!drag;
    frame.hidden = !loaded;
    $("empty").hidden = loaded;
    $("current-size").textContent = size ? `${dimensions(size)} px` : "";
    $("size-error").hidden = !invalid;
    for (const field of [widthInput, heightInput]) {
        field.disabled = !loaded || busy;
        field.setAttribute("aria-invalid", String(invalid));
        if (invalid) field.setAttribute("aria-describedby", "size-error");
        else field.removeAttribute("aria-describedby");
    }
    $("suggestion").hidden = !proposed;
    $("suggestion").disabled = busy;
    if (proposed) $("suggestion").textContent = `С пропорциями: ${dimensions(proposed)}`;
    aspect.disabled = busy;
    for (const button of presets) button.disabled = !loaded || busy;
    $("undo").disabled = !loaded || busy || !(back.length || (typingStart && (!equal(typingStart, size) || invalid)));
    $("redo").disabled = busy || !!typingStart || forward.length === 0;
    $("download").disabled = !loaded || invalid || busy;
    $("open").disabled = busy;
    $("paste").disabled = busy;
    schedulePreview();
}

function announce() {
    if (size) $("announcement").textContent = `Размер изображения ${dimensions(size)} пикселей.`;
}

function showNotice(message) {
    const notice = $("notice");
    clearTimeout(noticeTimer);
    notice.hidden = false;
    notice.textContent = message;
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}

function restingFrame() {
    const padding = viewport.width < 470 ? 54 : 86;
    const scale = Math.min(Math.max(1, viewport.width - padding) / size.width,
                           Math.max(1, viewport.height - padding) / size.height);
    return previewBox(scale, viewport.width / 2, viewport.height / 2);
}

function previewBox(scale, centerX, centerY) {
    return { scale, centerX, centerY, width: size.width * scale, height: size.height * scale };
}

function schedulePreview() {
    if (painting) return;
    painting = true;
    requestAnimationFrame(() => {
        painting = false;
        if (!size) return;
        const origin = drag?.initial;
        const box = origin
            ? previewBox(origin.scale,
                origin.centerX + drag.x * (size.width * origin.scale - origin.width) / 2,
                origin.centerY + drag.y * (size.height * origin.scale - origin.height) / 2)
            : restingFrame();
        frame.style.left = `${box.centerX - box.width / 2}px`;
        frame.style.top = `${box.centerY - box.height / 2}px`;
        frame.style.width = `${box.width}px`;
        frame.style.height = `${box.height}px`;
        frame.style.setProperty("--hit-width", `${Math.min(44, Math.max(15, box.width / 2))}px`);
        frame.style.setProperty("--hit-height", `${Math.min(44, Math.max(15, box.height / 2))}px`);
    });
}

function moveHandle(event) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 2) return;
    if (!drag.moved) {
        finishTyping();
        drag.moved = true;
    }
    const unit = drag.initial.scale;
    size = resized(drag.previous, drag.x, drag.y, drag.x * dx / unit, drag.y * dy / unit, drag.locked);
    syncFields();
    update();
}

function finishDrag(event, cancelled = false) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const { previous, moved, handle } = drag;
    drag = null;
    handle.classList.remove("active");
    if (moved) {
        if (cancelled) {
            size = previous;
            syncFields();
        } else {
            record(previous);
        }
        announce();
    }
    update();
}

function bindHandle(handle) {
    const x = Number(handle.dataset.x);
    const y = Number(handle.dataset.y);
    handle.style.setProperty("--x", `${(x + 1) * 50}%`);
    handle.style.setProperty("--y", `${(y + 1) * 50}%`);
    handle.style.setProperty("--cursor", !x ? "ns-resize" : !y ? "ew-resize" : x === y ? "nwse-resize" : "nesw-resize");
    handle.setAttribute("aria-describedby", "handle-help");
    handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !event.isPrimary || !size || drag || exporting) return;
        handle.setPointerCapture(event.pointerId);
        drag = {
            handle, x, y, pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
            previous: size, initial: restingFrame(), locked: aspect.checked, moved: false
        };
        handle.classList.add("active");
        update();
    });
    handle.addEventListener("pointermove", moveHandle);
    handle.addEventListener("pointerup", event => {
        moveHandle(event);
        finishDrag(event);
    });
    handle.addEventListener("pointercancel", event => finishDrag(event, true));
    handle.addEventListener("lostpointercapture", event => finishDrag(event, true));
    handle.addEventListener("keydown", event => {
        const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (!size || !Object.hasOwn(directions, event.key)) return;
        const [dx, dy] = directions[event.key];
        event.preventDefault();
        if (!(x * dx || y * dy)) return;
        const step = event.shiftKey ? 10 : 1;
        setSize(resized(size, x && dx, y && dy, x * dx * step, y * dy * step, aspect.checked));
    });
}

async function loadImage(url, label, ownURL = false, demoOnly = false) {
    const id = ++loadSequence;
    const image = new Image();
    image.src = url;
    let keepURL = false;
    try {
        await image.decode();
        if (id !== loadSequence || exporting || drag || (demoOnly && source)) return;
        if (source && (!equal(size, lastDownloaded ?? source.initialSize) || !outputDraft()) &&
            !window.confirm("Заменить фото? Несохранённые правки будут потеряны.")) return;
        if (source?.ownURL) URL.revokeObjectURL(source.url);
        size = fit(image.naturalWidth, image.naturalHeight);
        source = { image, url, label, ownURL, initialSize: size };
        keepURL = true;
        lastDownloaded = null;
        typingStart = null;
        back = [];
        forward = [];
        preview.src = url;
        $("file-label").textContent = label;
        $("file-label").title = label;
        syncFields();
        update();
        announce();
    } catch {
        if (id === loadSequence && !demoOnly) {
            showNotice("Не удалось открыть фото. Попробуй файл JPEG, PNG или WebP.");
        }
    } finally {
        if (ownURL && !keepURL) URL.revokeObjectURL(url);
    }
}

function openFile(file, label = file?.name || "Фото из буфера") {
    if (file && !exporting && !drag) loadImage(URL.createObjectURL(file), label, true);
}

function openExample(auto = false) {
    loadImage("./example.webp", "Пример · побережье", false, auto);
}

async function pastePhoto() {
    if (navigator.clipboard?.read) {
        try {
            const items = await navigator.clipboard.read();
            for (const item of items) {
                const type = item.types.find(value => value.startsWith("image/"));
                if (!type) continue;
                openFile(await item.getType(type), "Фото из буфера");
                return;
            }
            showNotice("В буфере обмена нет изображения.");
            return;
        } catch {
            // The browser shortcut still works when direct clipboard access is unavailable.
        }
    }
    showNotice("Скопируй фото и нажми Ctrl+V или ⌘V в этом окне.");
}

async function download() {
    const target = outputDraft();
    if (!source || !target || exporting || drag) return;
    finishTyping();
    exporting = true;
    update();
    try {
        const canvas = document.createElement("canvas");
        canvas.width = target.width;
        canvas.height = target.height;
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Canvas unavailable");
        context.fillStyle = "#000";
        context.fillRect(0, 0, target.width, target.height);
        context.imageSmoothingQuality = "high";
        context.drawImage(source.image, 0, 0, target.width, target.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .94));
        canvas.width = 0;
        canvas.height = 0;
        if (!blob || blob.type !== "image/jpeg") throw new Error("JPEG unavailable");
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        const filename = source.label.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "_");
        link.download = `${filename}-${target.width}x${target.height}.jpg`;
        link.href = url;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        lastDownloaded = target;
        showNotice(`JPEG ${dimensions(target)} px отправлен в загрузки.`);
    } catch {
        showNotice("Не удалось скачать JPEG. Попробуй уменьшить размер или открыть своё фото.");
    } finally {
        exporting = false;
        update();
    }
}

handles.forEach(bindHandle);
new ResizeObserver(([entry]) => {
    viewport = entry.contentRect;
    schedulePreview();
}).observe(stage);

function refreshScreen() {
    $("screen-size").textContent = dimensions(screenSize());
}

window.addEventListener("resize", refreshScreen);
refreshScreen();
widthInput.addEventListener("input", onType);
heightInput.addEventListener("input", onType);
aspect.addEventListener("change", update);
$("undo").addEventListener("click", undo);
$("redo").addEventListener("click", redo);
$("suggestion").addEventListener("click", () => setSize(suggestion()));
$("open").addEventListener("click", () => $("file").click());
$("paste").addEventListener("click", pastePhoto);
$("example").addEventListener("click", () => openExample());
$("download").addEventListener("click", download);
$("file").addEventListener("change", event => {
    openFile(event.currentTarget.files[0]);
    event.currentTarget.value = "";
});
presets.forEach(button => button.addEventListener("click", () => {
    const sizes = {
        screen: screenSize(),
        vertical: { width: 1080, height: 1920 },
        square: { width: 1080, height: 1080 }
    };
    setSize(sizes[button.dataset.preset]);
}));

document.addEventListener("paste", event => {
    const image = [...(event.clipboardData?.items ?? [])].find(item => item.type.startsWith("image/"));
    if (!image) return;
    event.preventDefault();
    openFile(image.getAsFile(), "Фото из буфера");
});
document.addEventListener("keydown", event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.target?.matches?.("input, textarea, [contenteditable]")) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y" && event.code !== "KeyZ" && event.code !== "KeyY") return;
    event.preventDefault();
    if (key === "y" || event.code === "KeyY" || event.shiftKey) redo();
    else undo();
});

function isFileDrag(event) {
    return event.dataTransfer?.types.includes("Files");
}

document.addEventListener("dragover", event => {
    if (isFileDrag(event)) event.preventDefault();
});
document.addEventListener("drop", event => {
    if (isFileDrag(event)) event.preventDefault();
});
stage.addEventListener("dragover", event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = exporting || drag ? "none" : "copy";
    $("drop-message").hidden = exporting || !!drag;
});
stage.addEventListener("dragleave", event => {
    if (!stage.contains(event.relatedTarget)) $("drop-message").hidden = true;
});
stage.addEventListener("drop", event => {
    event.preventDefault();
    $("drop-message").hidden = true;
    const files = [...event.dataTransfer.files];
    openFile(files.find(file => file.type.startsWith("image/")) ?? files[0]);
});

update();
openExample(true);
