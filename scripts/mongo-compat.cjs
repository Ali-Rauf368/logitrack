// Chooses a MongoDB server build this machine can run.
// MongoDB 5+ needs a CPU with AVX. Without it we use MongoDB 4.4 (still supports replica-set
// transactions), which needs OpenSSL 1.1 libraries; newer Linux ships OpenSSL 3, so those are
// fetched once from Ubuntu's archive into .local/openssl11 (no sudo needed).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");

function hasAvx() {
  try { return /\bavx\b/.test(fs.readFileSync("/proc/cpuinfo", "utf8")); } catch { return true; }
}

function openssl11Dir() {
  const candidates = [path.join(os.homedir(), ".local/mongodb44/lib"), path.join(root, ".local/openssl11")];
  for (const d of candidates) if (fs.existsSync(path.join(d, "libcrypto.so.1.1"))) return d;
  const dir = candidates[1], tmp = path.join(root, ".local/tmp");
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
  const pool = "http://security.ubuntu.com/ubuntu/pool/main/o/openssl/";
  const index = execSync(`curl -fsSL ${pool}`, { encoding: "utf8" });
  const deb = [...new Set(index.match(/libssl1\.1_1\.1\.1f-1ubuntu2[^"]*_amd64\.deb/g) || [])].sort().pop();
  if (!deb) throw new Error("Could not find the libssl1.1 package");
  execSync(`curl -fsSL ${pool}${deb} -o ${tmp}/libssl.deb && rm -rf ${tmp}/x && mkdir -p ${tmp}/x && dpkg-deb -x ${tmp}/libssl.deb ${tmp}/x && cp ${tmp}/x/usr/lib/x86_64-linux-gnu/lib{ssl,crypto}.so.1.1 ${dir}/`, { shell: "/bin/bash" });
  return dir;
}

/** Returns the MongoDB version to use and sets LD_LIBRARY_PATH when needed. */
function mongoCompat() {
  if (process.env.MONGOMS_VERSION) return { version: process.env.MONGOMS_VERSION };
  if (process.platform !== "linux" || hasAvx()) return { version: "7.0.14" };
  const lib = openssl11Dir();
  process.env.LD_LIBRARY_PATH = [lib, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  return { version: "4.4.29", libDir: lib };
}
module.exports = { mongoCompat };
