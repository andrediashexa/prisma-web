// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { hardwareWarnings, withoutDpdk } from "./hardware.ts"

test("the box's warnings are the WARNING lines of show hardware (#177)", () => {
  const text = "NIC   PCI\neno1  0000:02:00.0  tg3\nWARNING: eno1: NOT LOADED BY DPDK, which has no driver for it.\n  WARNING: eno2: NOT IN THE DATAPLANE (VPP). It switches and routes nothing.\nwarning: not this\n"
  assert.deepEqual(hardwareWarnings(text), ["eno1: NOT LOADED BY DPDK, which has no driver for it.", "eno2: NOT IN THE DATAPLANE (VPP). It switches and routes nothing."])
  assert.deepEqual(hardwareWarnings(undefined), [])
})

test("a card held by the dataplane on a Linux driver forwards without DPDK (#177)", () => {
  const holds = ["wan0", "eno1"]
  assert.equal(withoutDpdk({ name: "eno1", driver: "tg3", dpdk_driver: false }, holds), true)
  assert.equal(withoutDpdk({ name: "wan0", driver: "vfio-pci", dpdk_driver: true }, holds), false)
  assert.equal(withoutDpdk({ name: "eth0", driver: "virtio-pci", dpdk_driver: false }, holds), false, "Linux's only")
  assert.equal(withoutDpdk({ name: "eno1", driver: "", dpdk_driver: false }, holds), false, "no driver bound")
})
