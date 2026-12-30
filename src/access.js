const net = require("net");

const LOOPBACK = "127.0.0.0/8";
// Private, link-local and shared (Tailscale, CGNAT) addresses.
const LOCAL_NETWORKS = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10"];

function splitNetworks(value) {
  return (Array.isArray(value) ? value : String(value || "").split(/[\s,;]+/)).map(v => String(v).trim()).filter(Boolean);
}

function parseNetwork(entry) {
  const [address, mask = "32", extra] = entry.split("/");
  if (extra !== undefined || !net.isIPv4(address)) return null;
  if (/^\d{1,2}$/.test(mask) && Number(mask) <= 32) return { address, prefix: Number(mask) };
  if (!net.isIPv4(mask)) return null;
  const bits = mask.split(".").map(n => Number(n).toString(2).padStart(8, "0")).join("");
  return /^1*0*$/.test(bits) ? { address, prefix: bits.lastIndexOf("1") + 1 } : null;
}

function areNetworksValid(value) {
  return splitNetworks(value).every(parseNetwork);
}

// An empty list allows local networks. This computer is always allowed, invalid entries allow nobody.
function isAddressAllowed(address, allowedNetworks) {
  const networks = splitNetworks(allowedNetworks);
  const list = new net.BlockList();
  for (const network of [LOOPBACK, ...(networks.length ? networks : LOCAL_NETWORKS)].map(parseNetwork)) {
    if (network) list.addSubnet(network.address, network.prefix);
  }
  const ip = String(address || "").replace(/^::ffff:/i, "");
  return net.isIPv4(ip) && list.check(ip);
}

module.exports = {
  splitNetworks,
  areNetworksValid,
  isAddressAllowed
};
