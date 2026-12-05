import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 1_048_576;
const MAX_WIDTH = 1024;
const MAX_HEIGHT = 1024;

// Resolve the picture relative to this script, never the process working directory.
const scriptDir = dirname(fileURLToPath(import.meta.url));
const sourcePath = join(scriptDir, "entry.png");
const outputDir = resolve(process.env.MAKEFUN_OUTPUT_DIR?.trim() || "/output");
const targetPath = join(outputDir, "entry.png");

type PictureInfo = {
  format: "PNG" | "JPEG" | "unknown";
  width: number | null;
  height: number | null;
};

/** PNG: 8-byte signature, then IHDR with width/height as big-endian uint32. */
function readPngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// SOF0-SOF3, SOF5-SOF7, SOF9-SOF11, SOF13-SOF15 carry the frame dimensions.
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/** JPEG: walk the marker segments up to the first frame header. */
function readJpegSize(bytes: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++; // fill bytes
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++];

    // Standalone markers (TEM, RSTn, SOI) carry no payload.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    // End of image or start of scan: no frame header was found before the entropy data.
    if (marker === 0xd9 || marker === 0xda) return null;

    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;

    if (SOF_MARKERS.has(marker)) {
      if (length < 7) return null;
      return {
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
      };
    }
    offset += length;
  }
  return null;
}

function inspect(bytes: Buffer): PictureInfo {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const size = readPngSize(bytes);
    return { format: "PNG", width: size?.width ?? null, height: size?.height ?? null };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const size = readJpegSize(bytes);
    return { format: "JPEG", width: size?.width ?? null, height: size?.height ?? null };
  }
  return { format: "unknown", width: null, height: null };
}

/** Report every gate limit the picture is past. Diagnostics never stop the copy. */
function reportGateLimits(label: string, bytes: Buffer, info: PictureInfo): void {
  const problems: string[] = [];

  if (bytes.length > MAX_BYTES) {
    problems.push(`picture is ${bytes.length} bytes, over the ${MAX_BYTES}-byte limit`);
  }
  if (info.width !== null && info.width > MAX_WIDTH) {
    problems.push(`picture is ${info.width} px wide, over the ${MAX_WIDTH} px limit`);
  }
  if (info.height !== null && info.height > MAX_HEIGHT) {
    problems.push(`picture is ${info.height} px high, over the ${MAX_HEIGHT} px limit`);
  }
  if (info.format === "unknown") {
    problems.push("first bytes are neither PNG (89 50 4E 47) nor JPEG (FF D8 FF)");
  }

  for (const problem of problems) {
    console.error(`gate [${label}]: ${problem}`);
  }
}

function main(): number {
  let sourceBytes: Buffer;
  try {
    sourceBytes = readFileSync(sourcePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      console.error(`error: source picture is missing: ${sourcePath}`);
    } else {
      console.error(`error: cannot read source picture ${sourcePath}: ${(error as Error).message}`);
    }
    return 1;
  }

  const sourceInfo = inspect(sourceBytes);
  reportGateLimits("before copy", sourceBytes, sourceInfo);

  try {
    mkdirSync(outputDir, { recursive: true });
    copyFileSync(sourcePath, targetPath);
  } catch (error) {
    console.error(`error: could not write ${targetPath}: ${(error as Error).message}`);
    return 1;
  }

  const copiedBytes = readFileSync(targetPath);
  reportGateLimits("after copy", copiedBytes, inspect(copiedBytes));

  const dimensions =
    sourceInfo.width !== null && sourceInfo.height !== null
      ? `${sourceInfo.width}x${sourceInfo.height} px`
      : "pixel size unknown";
  console.log(`entry.png copied to ${targetPath}: ${copiedBytes.length} bytes, ${dimensions}`);
  return 0;
}

process.exitCode = main();
