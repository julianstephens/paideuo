/* oxlint-disable import/no-commonjs */
const MAX_UPLOAD = 5 * 1024 * 1024;
const MAX_OUTPUT = 8 * 1024 * 1024;
const invalid = () => {
  throw Error(
    "Choose a static, valid JPEG, PNG or WebP image within the size and dimension limits.",
  );
};
const ascii = (b, i, s) =>
  i + s.length <= b.length && [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
const big = (b, i, n) => {
  let v = 0;
  for (let j = 0; j < n; j++) v = v * 256 + b[i + j];
  return v;
};
const little = (b, i, n) => {
  let v = 0;
  for (let j = n - 1; j >= 0; j--) v = v * 256 + b[i + j];
  return v;
};
const dimensions = (contentType, width, height) => {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 8192 ||
    height > 8192 ||
    width * height > 16777216
  )
    invalid();
  return { contentType, width, height };
};
// Inspect before invoking a decoder; bound both compressed payload and pixel allocation.
// The native thumbnail decoder verifies the full raster (headers alone are not acceptance).
const inspect = (b, limit = MAX_UPLOAD) => {
  if (!b || b.length < 12 || b.length > limit) invalid();
  if (
    b[0] === 137 &&
    ascii(b, 1, "PNG") &&
    b[4] === 13 &&
    b[5] === 10 &&
    b[6] === 26 &&
    b[7] === 10
  ) {
    if (b.length < 45 || big(b, 8, 4) !== 13 || !ascii(b, 12, "IHDR")) invalid();
    const result = dimensions("image/png", big(b, 16, 4), big(b, 20, 4));
    for (let i = 8; i + 12 <= b.length;) {
      const len = big(b, i, 4),
        end = i + 12 + len;
      if (end > b.length || ascii(b, i + 4, "acTL")) invalid();
      if (ascii(b, i + 4, "IEND")) {
        if (len !== 0 || end !== b.length) invalid();
        return result;
      }
      i = end;
    }
    invalid();
  }
  if (b[0] === 255 && b[1] === 216 && b[b.length - 2] === 255 && b[b.length - 1] === 217) {
    const sof = [192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207];
    let result;
    for (let i = 2; i < b.length;) {
      if (b[i++] !== 255) invalid();
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 218) {
        if (result) return result;
        invalid();
      }
      if (marker === 217 || i + 2 > b.length) invalid();
      const len = big(b, i, 2);
      if (len < 2 || i + len > b.length) invalid();
      if (sof.includes(marker)) {
        if (len < 8 || result) invalid();
        result = dimensions("image/jpeg", big(b, i + 5, 2), big(b, i + 3, 2));
      }
      i += len;
    }
    invalid();
  }
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") && little(b, 4, 4) + 8 === b.length) {
    let canvas,
      raster,
      i = 12;
    for (; i + 8 <= b.length;) {
      const len = little(b, i + 4, 4),
        p = i + 8,
        end = p + len + (len % 2);
      if (end > b.length || ascii(b, i, "ANIM") || ascii(b, i, "ANMF")) invalid();
      if (ascii(b, i, "VP8X")) {
        if (len !== 10 || b[p] & 2 || canvas) invalid();
        canvas = dimensions("image/webp", little(b, p + 4, 3) + 1, little(b, p + 7, 3) + 1);
      } else if (ascii(b, i, "VP8L")) {
        if (len < 5 || b[p] !== 47 || raster) invalid();
        raster = dimensions(
          "image/webp",
          1 + b[p + 1] + ((b[p + 2] & 63) << 8),
          1 + (b[p + 2] >> 6) + (b[p + 3] << 2) + ((b[p + 4] & 15) << 10),
        );
      } else if (ascii(b, i, "VP8 ")) {
        if (len < 10 || b[p] & 1 || b[p + 3] !== 157 || b[p + 4] !== 1 || b[p + 5] !== 42 || raster)
          invalid();
        raster = dimensions("image/webp", little(b, p + 6, 2) & 16383, little(b, p + 8, 2) & 16383);
      }
      i = end;
    }
    if (
      i !== b.length ||
      !raster ||
      (canvas && (canvas.width !== raster.width || canvas.height !== raster.height))
    )
      invalid();
    return raster;
  }
  invalid();
};
const decodeBase64 = (s) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  if (
    typeof s !== "string" ||
    !s.length ||
    s.length > 4 * Math.ceil(MAX_UPLOAD / 3) ||
    s.length % 4
  )
    invalid();
  const bytes = [];
  for (let i = 0; i < s.length; i += 4) {
    const a = alphabet.indexOf(s[i]),
      b = alphabet.indexOf(s[i + 1]);
    const c = alphabet.indexOf(s[i + 2]),
      d = alphabet.indexOf(s[i + 3]);
    if (
      a < 0 ||
      b < 0 ||
      (c < 0 && (s[i + 2] !== "=" || s[i + 3] !== "=" || b & 15)) ||
      (d < 0 && (s[i + 3] !== "=" || (c >= 0 && c & 3))) ||
      ((c < 0 || d < 0) && i + 4 !== s.length)
    )
      invalid();
    bytes.push((a << 2) | (b >> 4));
    if (c >= 0) bytes.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) bytes.push(((c & 3) << 6) | d);
  }
  if (bytes.length > MAX_UPLOAD) invalid();
  return bytes;
};
module.exports = { MAX_UPLOAD, MAX_OUTPUT, inspect, decodeBase64 };
