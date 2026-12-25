/* oxlint-disable import/no-commonjs */
const format = require("./library-image-format.cjs");
const unavailable = () => new ApiError(503, "Library image storage is unavailable.");
const open = () => {
  const config = ["BUCKET", "REGION", "ENDPOINT", "ACCESS_KEY", "SECRET_KEY"].map((name) =>
    $os.getenv("PAIDEUO_MEDIA_S3_" + name),
  );
  if (config.some((v) => !v)) throw unavailable();
  try {
    return $filesystem.s3(...config, true);
  } catch {
    throw unavailable();
  }
};
const close = (resource) => {
  try {
    resource.close();
  } catch {}
};
const read = (fs, key) => {
  const reader = fs.getReader(key);
  try {
    return toBytes(reader, format.MAX_OUTPUT + 1);
  } finally {
    close(reader);
  }
};
const render = (bytes) => {
  let input;
  try {
    input = format.inspect(bytes);
  } catch {
    throw new BadRequestError("Invalid image format, size or dimensions.");
  }
  const dir = $os.tempDir() + "/paideuo-media-" + $security.randomString(32);
  let fs;
  try {
    $os.mkdir(dir, 0o700);
    fs = $filesystem.local(dir);
    // Native decoder creates only the two bounded derivatives; never store raw upload.
    const ext = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" }[
      input.contentType
    ];
    fs.upload(bytes, "source" + ext);
    const variants = {};
    for (const [name, size] of [
      ["display", "1024x1024f"],
      ["thumbnail", "128x128"],
    ]) {
      fs.createThumb("source" + ext, name + ext, size);
      const output = read(fs, name + ext);
      const info = format.inspect(output, format.MAX_OUTPUT);
      if (
        name === "display"
          ? info.width > 1024 || info.height > 1024
          : info.width !== 128 || info.height !== 128
      )
        throw Error("Unexpected thumbnail dimensions.");
      variants[name] = { bytes: output, metadata: { ...info, byteSize: output.length } };
    }
    return variants;
  } catch {
    throw new BadRequestError("Image could not be decoded and resized.");
  } finally {
    if (fs) close(fs);
    try {
      $os.removeAll(dir);
    } catch {}
  }
};
const key = (owner, revision, name) => "library-images/v1/" + owner + "/" + revision + "/" + name;
const withStorage = (fn) => {
  const fs = open();
  try {
    return fn(fs);
  } catch {
    throw unavailable();
  } finally {
    close(fs);
  }
};
const put = (owner, revision, images) =>
  withStorage((fs) => {
    for (const name of ["display", "thumbnail"])
      fs.upload(images[name].bytes, key(owner, revision, name));
  });
const get = (owner, revision, name, length) =>
  withStorage((fs) => {
    const bytes = read(fs, key(owner, revision, name));
    if (bytes.length !== length) throw Error("Unexpected object length.");
    return bytes;
  });
const remove = (owner, revision) =>
  withStorage((fs) => {
    // Listing and deleting the private revision prefix also succeeds when a prior
    // partial upload or cleanup left one or both keys absent.
    const errors = fs.deletePrefix(key(owner, revision, ""));
    if (errors?.length) throw Error("Incomplete media cleanup.");
  });
module.exports = { render, put, get, remove };
