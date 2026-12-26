/* oxlint-disable import/no-commonjs */
const format = require("./library-image-format.cjs");
// Only these fixed messages may cross the API boundary. PocketBase S3 errors
// can contain raw XML, signed URLs, access-key IDs and request details.
const messages = Object.freeze({
  configuration:
    "Library image storage is not configured. Check all five PAIDEUO_MEDIA_S3_* variables on PocketBase.",
  endpoint:
    "Library image storage endpoint is invalid. Use the Garage S3 API origin, not the admin or website endpoint.",
  authentication:
    "Library image storage rejected S3 authentication. Check the Garage access key, secret, region, server clock and proxy signing host.",
  permission:
    "Library image storage denied access. Check the application's read and write grants on the private Garage bucket and the S3 proxy access policy.",
  bucket: "Library image storage bucket was not found. Check the bucket name and S3 API endpoint.",
  tls: "Library image storage could not establish TLS. Check the endpoint scheme and PocketBase container's trusted certificates.",
  connection:
    "Library image storage could not reach Garage. Check DNS, network connectivity and endpoint port from PocketBase.",
  timeout: "Library image storage timed out. Check Garage availability and proxy timeouts.",
  service:
    "Library image storage service is unavailable or overloaded. Check Garage and retry after it recovers.",
  open: "Library image storage could not initialize its S3 client. Check the PocketBase media configuration.",
  write: "Library image storage could not write the image. Check Garage and its S3 proxy logs.",
  read: "Library image storage could not read the image. Check Garage and its S3 proxy logs.",
  cleanup:
    "Library image storage could not clean up a retired image. Check Garage and its S3 proxy logs.",
});
const unavailable = (reason) => new ApiError(503, messages[reason]);
const publicErrorMessage = (error) =>
  error.status === 503 && Object.values(messages).includes(error.message) ? error.message : null;
const failureReason = (error, fallback) => {
  // Inspect the native error only to select a fixed diagnostic, never forward
  // its text or the provider's XML to MCP, HTTP or the application logger.
  const detail = String(error);
  if (
    /InvalidAccessKeyId|SignatureDoesNotMatch|AuthorizationHeaderMalformed|RequestTimeTooSkewed|InvalidToken|ExpiredToken|InvalidSignature/i.test(
      detail,
    )
  )
    return "authentication";
  if (/AccessDenied|Forbidden|403 S3ResponseError/i.test(detail)) return "permission";
  if (/NoSuchBucket/i.test(detail)) return "bucket";
  if (/x509:|tls:|certificate|server gave HTTP response to HTTPS client/i.test(detail))
    return "tls";
  if (
    /no such host|connection refused|network is unreachable|no route to host|connection reset/i.test(
      detail,
    )
  )
    return "connection";
  if (/timeout|deadline exceeded/i.test(detail)) return "timeout";
  if (/ServiceUnavailable|SlowDown|503 S3ResponseError|503 Service Unavailable/i.test(detail))
    return "service";
  if (/invalid URL|unsupported protocol scheme|invalid port|missing protocol scheme/i.test(detail))
    return "endpoint";
  return fallback;
};
const configuration = () => {
  const config = ["BUCKET", "REGION", "ENDPOINT", "ACCESS_KEY", "SECRET_KEY"].map((name) =>
    $os.getenv("PAIDEUO_MEDIA_S3_" + name),
  );
  if (config.some((v) => !v || !v.trim())) throw unavailable("configuration");
  // Trim accidental whitespace in non-secret values. Credentials remain exact.
  for (let i = 0; i < 3; i++) config[i] = config[i].trim();
  // Path-style S3 appends the bucket and object path itself. An endpoint
  // containing a bucket suffix, query, or credentials would misroute or mis-sign.
  const endpointOrigin = config[2].replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!endpointOrigin || /[\s/@?#]/.test(endpointOrigin)) throw unavailable("endpoint");
  return config;
};
const checkConfiguration = () => {
  configuration();
};
const open = () => {
  const config = configuration();
  try {
    return $filesystem.s3(...config, true);
  } catch (error) {
    throw unavailable(failureReason(error, "open"));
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
const withStorage = (operation, fn) => {
  const fs = open();
  try {
    return fn(fs);
  } catch (error) {
    throw unavailable(failureReason(error, operation));
  } finally {
    close(fs);
  }
};
const put = (owner, revision, images) =>
  withStorage("write", (fs) => {
    for (const name of ["display", "thumbnail"])
      fs.upload(images[name].bytes, key(owner, revision, name));
  });
const get = (owner, revision, name, length) =>
  withStorage("read", (fs) => {
    const bytes = read(fs, key(owner, revision, name));
    if (bytes.length !== length) throw Error("Unexpected object length.");
    return bytes;
  });
const remove = (owner, revision) =>
  withStorage("cleanup", (fs) => {
    // Listing and deleting the private revision prefix also succeeds when a prior
    // partial upload or cleanup left one or both keys absent.
    const errors = fs.deletePrefix(key(owner, revision, ""));
    if (errors?.length) throw Error("Incomplete media cleanup.");
  });
module.exports = { render, put, get, remove, checkConfiguration, publicErrorMessage };
