// src/ingestion/library/CoverPicker.tsx
// A reader-chosen cover (CONTEXT.md "Cover") — the Cover part of a book's
// Reading details. The reader chooses a picture from their device and crops
// it to the 2:3 cover shape: the frame stays still and the picture moves
// behind it. Three native sliders (Zoom, Left to right, Top to bottom) are
// the whole keyboard and screen-reader path; dragging the picture in the
// frame is a pointer convenience over the same crop. The preview is drawn
// from the same window the stored cover is drawn from (coverCrop.ts), so
// what shows in the frame is what is saved.
//
// Everything here is a DRAFT, like the rest of Reading details: the picture,
// the crop and "Use the book's own cover" live in the dialog's state, and
// only the dialog's Save writes (Pitfall 8 — the one write site). The
// picture never leaves the device; the stored cover is the canvas's own
// re-drawn output, never the uploaded file's bytes.
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import type { Book } from "../../content/schema";
import { BookCover } from "./BookCover";
import {
  COVER_UPLOAD_ACCEPT,
  cropPosition,
  cropWindow,
  maxZoom,
  openCoverPicture,
  panCrop,
  withPosition,
  zoomCrop,
  INITIAL_CROP,
  type CoverCrop,
  type CoverPicture,
  type CoverPictureRefusal,
} from "./coverCrop";

/** The preview canvas's drawing size (2:3; CSS scales it to the frame). */
const PREVIEW_WIDTH = 320;
const PREVIEW_HEIGHT = 480;

const REFUSALS: Record<CoverPictureRefusal, string> = {
  "too-large": "That picture is larger than 20 MB. Choose a smaller one.",
  "not-a-picture":
    "Keepbook couldn't read that file as a picture. Choose a JPEG, PNG, WebP, GIF, or AVIF image.",
};

export interface CoverPickerProps {
  book: Book;
  /** The chosen picture being cropped, or null. */
  picture: CoverPicture | null;
  crop: CoverCrop;
  /** The reader asked to drop their cover and show the book's own. */
  useOriginal: boolean;
  onPicture: (picture: CoverPicture | null) => void;
  onCrop: (crop: CoverCrop) => void;
  onUseOriginal: (useOriginal: boolean) => void;
  disabled?: boolean;
}

export function CoverPicker({
  book,
  picture,
  crop,
  useOriginal,
  onPicture,
  onCrop,
  onUseOriginal,
  disabled = false,
}: CoverPickerProps) {
  const id = useId();
  const fileId = `${id}-file`;
  const [refusal, setRefusal] = useState<CoverPictureRefusal | null>(null);
  const [reading, setReading] = useState(false);

  async function choose(file: File | undefined) {
    if (file === undefined) return;
    setReading(true);
    setRefusal(null);
    const opened = await openCoverPicture(file);
    setReading(false);
    if (!opened.ok) {
      setRefusal(opened.reason);
      return;
    }
    onPicture(opened.picture);
    onCrop(INITIAL_CROP);
    onUseOriginal(false);
  }

  const hasReaderCover = book.readerCoverAssetId !== undefined;
  // The cover as it will be after Save when no new picture is chosen.
  const shownBook = useOriginal ? { ...book, readerCoverAssetId: undefined } : book;

  return (
    <fieldset className="cover-picker" disabled={disabled}>
      <legend>Cover</legend>
      {picture !== null ? (
        <CoverCropEditor picture={picture} crop={crop} onCrop={onCrop} idBase={id} />
      ) : (
        <div className="cover-picker-current">
          <BookCover book={shownBook} />
        </div>
      )}
      <div className="cover-picker-controls">
        <label htmlFor={fileId}>
          {picture !== null ? "Choose a different picture" : "Choose a picture"}
        </label>
        <input
          id={fileId}
          type="file"
          accept={COVER_UPLOAD_ACCEPT}
          disabled={disabled || reading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Clear the input so choosing the same file again still reads.
            e.target.value = "";
            void choose(file);
          }}
        />
        {picture !== null && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              onPicture(null);
              setRefusal(null);
            }}
          >
            Don't use this picture
          </button>
        )}
        {picture === null && hasReaderCover && !useOriginal && (
          <button type="button" className="btn btn-quiet" onClick={() => onUseOriginal(true)}>
            Use the book's own cover
          </button>
        )}
        {picture === null && useOriginal && (
          <>
            <p className="edit-metadata-hint">
              {book.coverAssetId !== undefined
                ? "The book's own cover shows after you save."
                : "The book has no cover of its own, so its title and author show after you save."}
            </p>
            <button type="button" className="btn btn-quiet" onClick={() => onUseOriginal(false)}>
              Keep my cover
            </button>
          </>
        )}
        {refusal !== null && (
          <p className="edit-metadata-hint cover-picker-refusal" role="alert">
            {REFUSALS[refusal]}
          </p>
        )}
      </div>
    </fieldset>
  );
}

interface CoverCropEditorProps {
  picture: CoverPicture;
  crop: CoverCrop;
  onCrop: (crop: CoverCrop) => void;
  idBase: string;
}

/** The crop frame and its three sliders. */
function CoverCropEditor({ picture, crop, onCrop, idBase }: CoverCropEditorProps) {
  const size = { width: picture.width, height: picture.height };
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; crop: CoverCrop; w: number; h: number } | null>(null);
  const win = cropWindow(size, crop);
  const position = cropPosition(size, crop);
  const zoomMax = maxZoom(size);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      picture.source,
      win.x,
      win.y,
      win.width,
      win.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
  }, [picture, win.x, win.y, win.width, win.height]);

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, crop, w: rect.width, h: rect.height };
  }
  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const start = drag.current;
    if (start === null) return;
    onCrop(
      panCrop(size, start.crop, (e.clientX - start.x) / start.w, (e.clientY - start.y) / start.h),
    );
  }
  function endDrag() {
    drag.current = null;
  }

  const percent = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="cover-crop">
      <div className="cover-crop-frame">
        {/* Decorative: the sliders below name and operate the crop. */}
        <canvas
          ref={canvasRef}
          width={PREVIEW_WIDTH}
          height={PREVIEW_HEIGHT}
          aria-hidden="true"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      </div>
      <div className="cover-crop-sliders">
        <label htmlFor={`${idBase}-zoom`}>Zoom</label>
        <input
          id={`${idBase}-zoom`}
          type="range"
          min={1}
          max={zoomMax}
          step={0.05}
          value={crop.zoom}
          aria-valuetext={percent(crop.zoom)}
          disabled={zoomMax <= 1}
          onChange={(e) => onCrop(zoomCrop(size, crop, Number(e.target.value)))}
        />
        <label htmlFor={`${idBase}-x`}>Left to right</label>
        <input
          id={`${idBase}-x`}
          type="range"
          min={0}
          max={100}
          step={1}
          value={Math.round(position.x * 100)}
          aria-valuetext={percent(position.x)}
          disabled={!position.room.x}
          onChange={(e) => onCrop(withPosition(size, crop, "x", Number(e.target.value) / 100))}
        />
        <label htmlFor={`${idBase}-y`}>Top to bottom</label>
        <input
          id={`${idBase}-y`}
          type="range"
          min={0}
          max={100}
          step={1}
          value={Math.round(position.y * 100)}
          aria-valuetext={percent(position.y)}
          disabled={!position.room.y}
          onChange={(e) => onCrop(withPosition(size, crop, "y", Number(e.target.value) / 100))}
        />
      </div>
    </div>
  );
}
