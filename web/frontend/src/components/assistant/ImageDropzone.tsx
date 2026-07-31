// -----------------------------------------------------------------------------
// TaxLens — ImageDropzone (V2 §1 / §3): guided "drop a screenshot" input.
//
// A friendly, fully-accessible image intake for the Copilot dock's "Decode a
// screenshot" section. It accepts an image THREE ways:
//   • a file picker (click / keyboard-activate the drop area),
//   • drag-and-drop onto the drop area,
//   • a clipboard PASTE (Cmd/Ctrl-V) while the area is focused.
//
// On select it draws the image to an offscreen canvas, DOWNSCALES it to ≤1024px
// on the longest edge, and exports `canvas.toDataURL("image/jpeg", 0.7)` — this
// is the PRIME PRINCIPLE (minimize NVIDIA intake): the network only ever sees a
// small, compressed JPEG data URL, never the raw multi-MB original. The compact
// data URL is handed back via `onImage(dataUrl)`.
//
// Shows a thumbnail preview + a "Remove" control once an image is staged. It
// NEVER throws: every decode/canvas/read path is guarded and failures surface a
// gentle inline note instead of bubbling. No network here — the dock owns the
// actual `assistantVision` call.
// -----------------------------------------------------------------------------

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { ImagePlus, ScanText, Trash2, Loader2 } from "lucide-react";

/** Longest-edge cap for the downscaled image (prime principle: lean intake). */
const MAX_EDGE = 1024;
/** JPEG quality for the exported data URL. */
const JPEG_QUALITY = 0.7;
/** Reject absurdly large source files early (defensive; ~20MB). */
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;

export interface ImageDropzoneProps {
  /** Called with a compact `data:image/jpeg;base64,...` URL after downscale. */
  onImage: (dataUrl: string) => void;
}

/**
 * Downscale a loaded HTMLImageElement to ≤MAX_EDGE on its longest side and
 * export a JPEG data URL. Returns null on any canvas/encoding failure (never
 * throws). Kept synchronous — the async work is loading the image, done above.
 */
function downscaleToDataUrl(img: HTMLImageElement): string | null {
  try {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return null;

    const longest = Math.max(w, h);
    const scale = longest > MAX_EDGE ? MAX_EDGE / longest : 1;
    // Round DOWN to whole pixels; guarantee at least 1px each side.
    const targetW = Math.max(1, Math.floor(w * scale));
    const targetH = Math.max(1, Math.floor(h * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // White matte behind any transparency so JPEG doesn't render it black.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const url = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    // toDataURL can return "data:," on a tainted/oversized canvas.
    if (!url || !url.startsWith("data:image/")) return null;
    return url;
  } catch {
    return null;
  }
}

export function ImageDropzone({ onImage }: ImageDropzoneProps) {
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  // Guard against setState after unmount (async image load).
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  /**
   * Turn a File/Blob into a downscaled JPEG data URL and emit it. Guards every
   * step; on failure sets a friendly inline error and never throws.
   */
  const handleFile = useCallback(
    (file: File | null | undefined) => {
      setError(null);
      if (!file) return;
      if (!file.type || !file.type.startsWith("image/")) {
        setError("That doesn't look like an image. Try a PNG or JPEG screenshot.");
        return;
      }
      if (file.size > MAX_SOURCE_BYTES) {
        setError("That image is very large — try a screenshot or a smaller file.");
        return;
      }

      setBusy(true);
      let objectUrl: string | null = null;
      try {
        objectUrl = URL.createObjectURL(file);
      } catch {
        setBusy(false);
        setError("Couldn't read that image. Please try another file.");
        return;
      }

      const img = new Image();
      const cleanup = () => {
        if (objectUrl) {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            /* ignore */
          }
        }
      };

      img.onload = () => {
        const dataUrl = downscaleToDataUrl(img);
        cleanup();
        if (!aliveRef.current) return;
        setBusy(false);
        if (!dataUrl) {
          setError("Couldn't process that image. Please try another screenshot.");
          return;
        }
        setPreview(dataUrl);
        try {
          onImage(dataUrl);
        } catch {
          /* the parent's handler failing must not break the dropzone */
        }
      };
      img.onerror = () => {
        cleanup();
        if (!aliveRef.current) return;
        setBusy(false);
        setError("Couldn't open that image. Please try another file.");
      };

      try {
        img.src = objectUrl;
      } catch {
        cleanup();
        setBusy(false);
        setError("Couldn't read that image. Please try another file.");
      }
    },
    [onImage],
  );

  // --- File picker ---------------------------------------------------------
  const onInputChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const f = e.target.files?.[0] ?? null;
      handleFile(f);
      // Allow re-selecting the same file immediately after a Remove.
      e.target.value = "";
    },
    [handleFile],
  );

  const openPicker = useCallback(() => {
    inputRef.current?.click();
  }, []);

  // --- Drag & drop ---------------------------------------------------------
  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setDragActive(false);
      const f = e.dataTransfer?.files?.[0] ?? null;
      handleFile(f);
    },
    [handleFile],
  );

  const onDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(true);
  }, []);

  const onDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  }, []);

  // --- Clipboard paste -----------------------------------------------------
  const onPaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) {
            e.preventDefault();
            handleFile(f);
            return;
          }
        }
      }
    },
    [handleFile],
  );

  // Keyboard: Enter/Space on the focused drop area opens the picker.
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openPicker();
      }
    },
    [openPicker],
  );

  const remove = useCallback(() => {
    setPreview(null);
    setError(null);
    setBusy(false);
    // Re-focus the drop area so keyboard users don't lose their place.
    dropRef.current?.focus();
  }, []);

  return (
    <div className="space-y-2">
      {/* Hidden native input drives the file picker (label associates it). */}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        onChange={onInputChange}
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
      />

      {!preview ? (
        <div
          ref={dropRef}
          role="button"
          tabIndex={0}
          aria-label="Add a screenshot: click to choose a file, or paste an image with Ctrl or Cmd V"
          onClick={openPicker}
          onKeyDown={onKeyDown}
          onDrop={onDrop}
          onDragOver={onDragOver}
          onDragEnter={onDragOver}
          onDragLeave={onDragLeave}
          onPaste={onPaste}
          className={[
            "flex cursor-pointer flex-col items-center justify-center gap-2",
            "rounded-xl border border-dashed px-4 py-6 text-center",
            "transition-colors duration-150",
            "focus-visible:border-primary/70",
            dragActive
              ? "border-primary/70 bg-primary/5"
              : "border-app bg-app-2 hover:border-primary/50",
          ].join(" ")}
        >
          {busy ? (
            <>
              <Loader2
                size={22}
                className="animate-spin text-primary-2"
                aria-hidden="true"
              />
              <span className="text-sm text-muted">Preparing your image…</span>
            </>
          ) : (
            <>
              <ImagePlus
                size={22}
                className="text-primary-2"
                aria-hidden="true"
              />
              <span className="text-sm font-medium text-app">
                Confused by a form or a tax code?
              </span>
              <span className="text-xs text-muted">
                Drop or paste a screenshot — I&apos;ll read it and explain it.
              </span>
              <span className="text-[0.7rem] text-faint">
                Click to choose a file · or paste with Ctrl/Cmd + V
              </span>
            </>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-xl border border-app bg-app-2 p-2.5">
          {/* Thumbnail preview of the staged (already-downscaled) image. */}
          <img
            src={preview}
            alt="Screenshot you added, ready to decode"
            className="h-14 w-14 shrink-0 rounded-lg border border-app object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-sm font-medium text-app">
              <ScanText size={14} className="text-primary-2" aria-hidden="true" />
              Screenshot ready
            </p>
            <p className="truncate text-xs text-muted">
              Downscaled and ready to read.
            </p>
          </div>
          <button
            type="button"
            onClick={remove}
            aria-label="Remove screenshot"
            title="Remove"
            className={[
              "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
              "border border-app bg-surface text-muted",
              "cursor-pointer transition-colors duration-150",
              "hover:border-danger/50 hover:text-danger focus-visible:text-danger",
            ].join(" ")}
          >
            <Trash2 size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {error && (
        <p className="text-xs text-danger" role="status" aria-live="polite">
          {error}
        </p>
      )}
    </div>
  );
}
