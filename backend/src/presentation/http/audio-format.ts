import type { AudioFormat } from "../../application/ports.js";

// 확장자나 Content-Type은 클라이언트가 마음대로 붙일 수 있다. 파일 앞부분(매직 바이트)으로 판별한다.
export function detectAudioFormat(bytes: Uint8Array): AudioFormat | null {
    const ascii = (start: number, end: number) =>
        String.fromCharCode(...bytes.subarray(start, end));

    if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE")
        return "wav";

    if (bytes.length >= 3 && ascii(0, 3) === "ID3") return "mp3";
    if (
        bytes.length >= 2 &&
        bytes[0] === 0xff &&
        ((bytes[1] ?? 0) & 0xe0) === 0xe0
    )
        return "mp3";

    return null;
}
