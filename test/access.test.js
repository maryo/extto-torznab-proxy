const test = require("node:test");
const assert = require("node:assert/strict");
const srv = require("../server.js");
const { isAddressAllowed } = require("../src/access");

test("isAddressAllowed: checks addresses with masks, always allows this computer", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.17.0.1", "192.168.1.99", "169.254.1.1", "100.100.1.1"]) {
    assert.equal(isAddressAllowed(ip, ""), true, ip);
  }
  for (const ip of ["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1"]) {
    assert.equal(isAddressAllowed(ip, ""), false, ip);
    assert.equal(isAddressAllowed(ip, "0.0.0.0/0"), true, ip);
  }

  for (const networks of ["192.168.1.0/24", "192.168.1.0/255.255.255.0", "10.0.0.5, 192.168.1.7/24"]) {
    assert.equal(isAddressAllowed("192.168.1.99", networks), true, networks);
    assert.equal(isAddressAllowed("::ffff:192.168.1.99", networks), true, networks);
    assert.equal(isAddressAllowed("127.5.6.7", networks), true, networks);
    assert.equal(isAddressAllowed("192.168.2.1", networks), false, networks);
    assert.equal(isAddressAllowed("", networks), false, networks);
  }
  assert.equal(isAddressAllowed("192.168.1.99", "127.0.0.1"), false);
  assert.equal(isAddressAllowed("192.168.1.99", "nonsense"), false);
  assert.equal(isAddressAllowed("192.168.1.99", "192.168.1.0/255.0.255.0"), false);
});

test("allowedNetworks: an invalid value in the form keeps the previous one, other addresses get 403", async () => {
  srv.setConfigForTest({ allowedNetworks: "10.0.0.0/8" });
  try {
    assert.equal(srv.parseForm("allowedNetworks=192.168.1.0/24+10.0.0.1").allowedNetworks, "192.168.1.0/24, 10.0.0.1");
    assert.equal(srv.parseForm("allowedNetworks=192.168.1.0/33").allowedNetworks, "10.0.0.0/8");
    assert.equal(srv.parseForm("allowedNetworks=").allowedNetworks, "");

    const request = async (remoteAddress) => {
      let status = 0;
      const res = { writeHead: (s) => { status = s; }, setHeader() {}, end() {} };
      await srv.server.listeners("request")[0]({ method: "GET", url: "/health", headers: {}, socket: { remoteAddress } }, res);
      return status;
    };
    assert.equal(await request("192.168.1.5"), 403);
    assert.equal(await request("10.1.2.3"), 200);
    assert.equal(await request("127.0.0.1"), 200);
  } finally {
    srv.setConfigForTest({ allowedNetworks: "" });
  }
});
