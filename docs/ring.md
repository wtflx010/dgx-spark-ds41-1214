# Ring collectives (engine/comm)

Our own all-reduce, all-gather and reduce-scatter over
ibverbs for the four-box ring, driven by GPU kernels that only touch memory, so that a whole decode
step, collectives included, is one CUDA graph. Everything here was measured on the ring itself
(ranks 0 rank 0, 1 rank 1, 2 rank 2, 3 rank 3).

**Status.** Built and tested across the four boxes: sums exact against a host reference and
bit-identical on every rank; 3 million random-size collectives with every payload word checked,
no mismatches; a 10 KB bf16 all-reduce takes **12.2 µs** back to back in a CUDA graph;
large all-reduces run at 9.3–9.6 GB/s.

## The ring

The four boxes are two ASUS Ascent GX10 (ranks 0 and 1) and two NVIDIA DGX Spark (ranks 2 and 3), all GB10
systems. Each box has one ConnectX-7 with two QSFP ports. Each port appears as two RDMA devices, one per PCI
domain (`rocep1s0f*` on domain 0000, `roceP2p1s0f*` on domain 0002), each a PCIe Gen5 x4 function
with its own netdev and /24 subnet. Port f0 faces the next rank, f1 the previous one. RoCE v2 is
GID index 3 on every device; netdev MTU 9000, RDMA active MTU 4096. The fleet file,
[`fleet/homelab.conf`](../fleet/homelab.conf), holds this table (`engine/comm/fleet.cpp` reads it for
the engine, `engine/server/fleet.sh` for the scripts); `micro/ring_links.sh` prints it from sysfs. On
other boxes, a copy with their devices, GID index, addresses and hostnames, passed as `FLEET=FILE`, is
all it takes: the scripts install it beside the engine as `fleet.conf` (`--fleet FILE` reads another;
run4.sh and service.sh pass `--rank`, so the hostnames matter only without it). Before the bootstrap,
each rank checks that the GID at `GID_INDEX` of each of its four devices is the IPv4-mapped address
the file gives that link, and stops otherwise, naming the device, the GID, the key and the file. The
scripts reach ranks 1–3 by SSH at the file's `RANK<r>_SSH` (10.0.0.4, .3 and .2 here). Only
`kSlowLink` stays compiled in (`engine/comm/ring_config.h`: L0, the 100G link): it routes the
reduce-scatter's relays, and the sums are in rank order whatever the route ([Protocol](#protocol)).

| Link | Speed | Domain 0: rocep1s0f0 → rocep1s0f1 | Domain 2: roceP2p1s0f0 → roceP2p1s0f1 |
|---|---|---|---|
| L0 rank 0 → rank 1 | **100G** | 192.168.6.1 → 192.168.6.2 (enp1s0f0np0 → enp1s0f1np1) | 192.168.7.1 → 192.168.7.2 |
| L1 rank 1 → rank 2 | 200G | 192.168.0.1 → 192.168.0.2 | 192.168.1.1 → 192.168.1.2 |
| L2 rank 2 → rank 3 | 200G | 192.168.4.1 → 192.168.4.2 | 192.168.5.1 → 192.168.5.2 |
| L3 rank 3 → rank 0 | 200G | 192.168.2.2 → 192.168.2.1 | 192.168.3.2 → 192.168.3.1 |

On every link the first box uses its f0 (next-facing) devices and the second box its f1 devices.

### Measured per box and per link

Streaming read bandwidth (`micro/bw.cu`), best GB/s: rank 0 236.2, rank 1 238.1, rank 2 235.9,
rank 3 236.8. There is no slow box.

GPU access to the host-memory kinds a collective buffer can use (`micro/hostmem.cu`):

| Memory | Read GB/s | Dependent load | RDMA-registrable |
|---|---|---|---|
| cudaMalloc (reference) | 236.4 | 0.33 µs | – |
| cudaHostAlloc | 178.4 | 0.41 µs | yes |
| cuMemCreate, `CU_MEM_LOCATION_TYPE_HOST_NUMA` | **236.0** | 0.42 µs | yes |

One-way latency per link on domain 0 (`micro/rdma_lat.cu`, run by `micro/ring_lat.sh`): CPU
ping-pong / GPU ping-pong through a CPU proxy, in µs:

| Payload | L0 | L1 | L2 | L3 |
|---|---|---|---|---|
| 64 B | 1.53 / 2.65 | 1.54 / 2.76 | 1.54 / 2.81 | 1.53 / 2.77 |
| 10 KB | 4.25 / 5.44 | 3.72 / 5.05 | 3.85 / 5.02 | 3.86 / 5.13 |
| 60 KB | 8.55 / 10.51 | 8.32 / 10.29 | 8.32 / 10.26 | 8.30 / 10.59 |

RDMA write bandwidth (`ib_write_bw`, run by `micro/ring_bw.sh`), the same at 1 MB and 8 MB. On L1,
one PCI domain gives 109 Gb/s and both at once 196 Gb/s (98 + 98): **one PCIe x4 function cannot
fill a 200G port**. On L0 the 100G cable is the limit: 98 Gb/s with one domain or both (49 + 49).
L0 is the ring's bandwidth bottleneck: 12.25 GB/s per direction.

## Protocol

**Region.** Each rank has one host region from `cuMemCreate` on the host NUMA node (2 MiB
granules), mapped for the GPU and the CPU at the same address and registered with all four RDMA
devices. Collective s uses buffer set p = s % 3 (`kSlots`); each set holds `send[p]`,
`from_prev[p]`, `from_next[p]` and `opp[p]` (cap bytes each) and eight 64-byte flags. The layout is identical on every rank, so a remote
address is the peer's base plus the same offset. Kernels find rank k's contribution in `send`
(their own), `from_prev`, `from_next` or `opp`.

**Post.** A kernel writes its contribution to `send[p]`, then the doorbell flag {seq, nbytes, op}
with a release store at system scope. The proxy sees it with an acquire load (LDAR) and issues
`dmb osh`, so the NIC's DMA read cannot see older data. Then it posts RDMA WRITEs to both
neighbours. Each neighbour gets part A (what it relays on to the opposite rank) and part B. Each
part is followed by its own 16-byte inline flag WRITE on the same RC queue pair, which the NIC
delivers after the data. From 4 KiB up, A goes on the domain-0 QP and B on the domain-1 QP at the
same time.

| op | to next: A / B | to prev: A / B | per link and direction |
|---|---|---|---|
| all-exchange (all-reduce, all-gather), n bytes | [h, n) / [0, h) | [0, h) / [h, n) | 1.5 n |
| reduce-scatter, quarter k (q = n/4) for rank k | half 1 of quarter r+2 / quarter r+1 | half 0 of quarter r+2 / quarter r−1 | 0.5 n |

(h is n/2 rounded down to 64 bytes.) Everything lands at the same offset as in the sender's buffer.

**Relay.** When part A from next has arrived (its flag), the proxy forwards it to prev's `opp`
buffer; part A from prev goes on to next. So the opposite rank's data crosses two links without a
GPU round trip, half each way round the ring. Consumers wait for six flags: A and B from each
neighbour and the two relayed halves (`wait_all`).

**Reduction.** Consumers sum the four contributions in fp32 in rank order, ((c0 + c1) + c2) + c3,
and round once (bf16: round to nearest even). Every rank therefore holds bit-identical results, and
a bulk all-reduce gives the same bits as an all-exchange one.

**Flow control** needs no credits and no resets. Every rank runs the same collectives in the same
order, and posts s only once it has (1) consumed s − 2 and (2) seen every rank's s − 1 arrive.
Plain collectives consume s − 1 before they post s, which is stricter; the bulk all-reduce uses
the slack to pipeline.

- A rank that writes s into a peer's buffer set (last used by s − 3) has seen the peer's s − 1,
  which the peer posted only after consuming s − 3.
- The opposite rank's `opp` buffer follows by the same argument, through the relaying neighbour.
- The own send buffer is free again once the neighbours have consumed its last use, because our NIC
  has then finished reading it.
- The relay sources are the exception, because the NIC reads them asynchronously. A relay of s
  towards prev is posted only after the relay of s − 1 towards next has completed (CQE), and vice
  versa. Before next can write s + 3 into our `from_next` it must have consumed s + 1, which needs
  our relay of s + 1 towards next, which we post only after our relay of s towards prev (the one
  that reads `from_next`) has completed.
- The own send buffer has readers inside the grid too. The pipelined reduce-scatters (the bulk
  reduce-scatter, the all-to-all by rows, the MoE's combine) have each block read its part of the
  own quarter as it reduces s, and write s + 2's send buffer (s − 1's) while s + 1 travels. Quarter k
  sits at k × the piece's length, so with a shorter last piece one block's copy lands on another
  block's part, and a block still reducing s − 1 would read the new piece. The copy therefore waits
  until every block has posted s + 1 (`wait_posted`), which each does only after reducing s − 1.
  The other kernels write only what the same block reads, or after a `wait_all` that every block
  passes only after its reads.

**Sequence numbers live in device memory** (`ch.seq`). Kernels read `next_seq(ch)`, which is the
last finished collective + 1, and the last block of `finish_grid` advances it. Graph replays
therefore advance by themselves; nothing is reset between replays or steps.

**Grids.**

- *Publishing.* A single-block producer publishes with one release store. With more blocks, each
  block fences at GPU scope and counts itself in; the last one fences at system scope and publishes.
- *Waiting.* In `wait_all` only block 0 polls host memory (the six arrival flags and the own
  doorbell), then passes the news on through device memory. When every block polled host flags
  and fenced at system scope, each block of grid size added ~2.4 µs.
- *Grid barrier.* Checking the own doorbell makes `wait_all` a grid barrier, which kernels that run
  several collectives in a row (the bulk all-reduce) need.
- *Residency.* Blocks that wait must all be resident, so a waiting kernel has at most 48 blocks.

**Bulk all-reduce.** Payloads are cut into chunks of up to cap bytes. Each chunk is a
reduce-scatter (rank r sums its quarter straight into its send buffer) followed by an all-gather of
the reduced quarters, all in one kernel. That moves 0.875 n per link and direction instead of 1.5 n.
The kernel pipelines one deep: as soon as chunk i's all-gather has arrived it copies chunk i + 1 in
and posts its reduce-scatter, then copies chunk i out while that travels.

## API

**Host** (`ring.h`). `comm::Ring ring(opts)` does the setup:

- bootstraps over TCP on the ring-link addresses (port 18620, bound to the specific address);
- connects two RC QPs to each neighbour, one per PCI domain;
- allocates and registers the region;
- starts the proxy thread, pinned to core 5. X925 cores 5–8 are for comm proxies (9 is the Engram
  worker's, 15 the engine's main thread's). The proxy spins: a sleeping core takes up to 433 µs to
  wake. After 1 s without traffic it polls every 50 µs instead, so an idle engine does not burn a
  core. That costs nothing measurable: a decode-step graph (80 × 10 KB) right after 2 s idle took
  1.05 ms (median of 5, worst 1.36), the same as one right after another; with constant spinning
  1.10 ms (`ring_test wake`).

`ring.dev()` is the `DevChannel` that kernels take by value. `Options`:

| Field | Default | Meaning |
|---|---|---|
| `rank` | from the hostname | this box's rank |
| `cap` | 1 MiB | bytes per contribution; the region is 12 × cap |
| `proxy_cpu` | 5 | core the proxy is pinned to (use 5–8) |
| `idle_backoff_ms`, `idle_poll_us` | 1000, 50 | back off to polling after this much idle time (0: always spin) |
| `bootstrap_timeout_s` | 600 | give up if a neighbour has not connected by then |
| `split_domains_from` | 4096 | send the two halves on both PCI domains from this size up |
| `relay_domain` | 1 | PCI domain for all-exchange relays |
| `trace` | 0 | record the first N collectives' timelines |
| loopback modes | off | single-box diagnostics |

`barrier()` and `allgather_host()` run over the bootstrap sockets; they are for setup and tests
only.

**Device**, for fusion (`ring_dev.cuh`):

```cpp
uint64_t s = comm::next_seq(ch);              // every block, kernel start
... write this rank's part to comm::send_buf(ch, s) ...      // e.g. a GEMV epilogue
comm::post_grid(ch, s, nbytes);               // every block; the last rings the proxy
// --- same or a later kernel (which reads the same next_seq: nothing called finish_grid) ---
comm::wait_all(ch, s);                        // every block
... comm::sum8_bf16(ch, s, off, f) / comm::src(ch, s, k) ...  // e.g. the next kernel's prologue
comm::finish_grid(ch, s);                     // every block; the last advances ch.seq
```

**Standalone kernels** (`collectives.h`), all graph-capturable:

- `allreduce_bf16/f32`;
- `allgather(ch, in, out, nbytes, stream)`: out = [in_0 | in_1 | in_2 | in_3], any multiple of
  16 bytes; above cap it runs in pipelined chunks. This is the call Engram's hand-off makes with its
  packed row segments (`engine/engram/engram.h`, docs/engram.md);
- `reduce_scatter_bf16/f32`;
- `allreduce_bulk_bf16/f32`: any size that is a multiple of 64 bytes; a `blocks` argument lets it
  share the GPU with other work;
- `argmax_rows`: per row, the best (value, index) of the four ranks, ties to the lower index. This
  is the all-gather for distributed Gumbel-max sampling.

**Build and test** on rank 0. `engine/comm/run4.sh` copies the binary, and the fleet file (`FLEET`) as
`fleet.conf`, to the fleet's `BIN_DIR` (`~/dsgb10/bin`) on every box,
starts ranks 1–3 detached and rank 0 in the foreground, then prints the worker log tails. It takes no
ring lock of its own, so it runs under `engine/server/ring.sh` like any job on the ring (`docs/GUIDE.md`), with `PREEMPT=0`, since a preemption stops only `dsgb10_rank`
processes on the workers:

```
cmake -S engine -B engine/build-comm -DCMAKE_BUILD_TYPE=Release && cmake --build engine/build-comm -j 8
OWNER=me PREEMPT=0 engine/server/ring.sh engine/comm/run4.sh engine/build-comm/comm/ring_test correct race integrity latency graph
OWNER=me PREEMPT=0 engine/server/ring.sh engine/comm/run4.sh engine/build-comm/comm/ring_test bulk --cap 4194304
OWNER=me PREEMPT=0 engine/server/ring.sh engine/comm/run4.sh engine/build-comm/comm/ring_test graph --trace 4000   # per-flag arrival times
OWNER=me PREEMPT=0 engine/server/ring.sh engine/comm/run4.sh engine/build-comm/comm/ring_test race --cap 4194304   # the engine's shapes, ~6 s
./engine/build-comm/comm/ring_test --mode proxy loop                       # one box, no network
```

This `run4.sh` takes no ring lock. While the service runs, run it inside `engine/server/ring.sh`
(`OWNER=me engine/server/ring.sh engine/comm/run4.sh …`), which waits for the ring as the engine's
`run4.sh` does.

`race` is the regression test of [the pipelined reduce-scatter send-buffer hazard](#pipelined-reduce-scatter-send-buffer-hazard), in ring_test's defaults. It runs
with every ring change. ring_test links its own copy of the comm library, built with
`DSGB10_COMM_TEST_HOOKS`. There, block 1 of the pipelined reduce-scatter, all-to-all and
multi-buffer all-gather can be stalled (`comm::test_stall`) after posting piece i + 1 and before
reading piece i, at the last i whose send buffer the short last piece reuses. The engine's
`dsgb10_comm` has no hook: its SASS is the same as without the test, but for the anonymous
namespace's hash in 13 names. Each case runs without and with a 2 ms stall and must be exact on
every rank. The shapes follow `--cap`; at the engine's 4 MiB they are the MoE's rows reduce-scatter
at 776 × 1280 fp32 (4 pieces, as a 3,100-row chunk) and 903 rows (5 pieces), attention's all-to-all
at 1,602 rows of 2,048 + 64 B (4 pieces), and the all-gather at 2,859 rows of 5,120 + 160 B (4
chunks).

## Results

**Correctness.** Tested from 16 B to 1 MiB: all-reduce (bf16, fp32), all-gather, reduce-scatter,
the split producer/consumer pattern and argmax. The bulk all-reduce was tested up to 6 MiB in
1 MiB chunks, including a partial chunk. All results are exact against a host reference with the
same summation order and identical on all ranks.

**Integrity: 0 mismatches on all four ranks**, twice: 3,000,000 collectives in graphs of 250,
sizes log-uniform from 16 B to 1 MiB (mean 101 KB), a third of them reduce-scatters (219 s with two
buffer sets on an idle ring; 166 s with three, while rank 2's GPU ran another job). And 100,000
bulk all-reduces of 64 B to 8 MiB (mean 390 KB, 1 MiB chunks) checked on the GPU, every element a
small integer that depends on the round, rank and index: 0 wrong sums. Every rank checks every word it receives against a pattern of (seq, sender,
word), so stale, torn or misplaced data would show. So would the NIC reading the send buffer before
the GPU's stores landed.

**Latency**, µs per collective, back to back in a graph (cap 2 MiB; redscat16 is a bf16
reduce-scatter of a vector of that size):

| bytes | allreduce16 | allreduce32 | allgather | redscat16 |
|---:|---:|---:|---:|---:|
| 64 | 7.69 | 7.56 | 8.77 | 7.45 |
| 1 K | 9.15 | 9.17 | 10.56 | 7.95 |
| 4 K | 10.24 | 10.27 | 11.64 | 9.30 |
| 10 K | 12.08 | 12.06 | 13.24 | 9.88 |
| 20 K | 15.48 | 15.47 | 16.75 | 11.67 |
| 60 K | 24.46 | 24.43 | 25.57 | 14.60 |
| 128 K | 38.22 | 38.19 | 39.20 | 19.01 |
| 256 K | 63.68 | 63.89 | 64.22 | 25.91 |
| 512 K | 110.11 | 110.23 | 110.16 | 43.03 |
| 1 M | 200.58 | 200.73 | 202.40 | 74.02 |
| 2 M | 383.61 | 383.66 | 402.88 | 129.54 |

**Decode step**: 80 all-reduces of 5120 elements, back to back in one graph.

| Variant | bf16, µs each | fp32, µs each |
|---|---:|---:|
| **Default** | **12.28 (0.98 ms per step)** | 15.61 (1.25 ms per step) |
| Proxy on core 19 instead of 5 | 12.17 | 15.54 |
| Published by one kernel, reduced by the next (the fusion pattern) | 13.14 per pair | – |
| Relays on domain 0 instead of 1 (no difference) | 12.07 | 15.38 |
| Without the domain split | 12.77 | 16.57 |
| First version: four flags, one domain, 2–3 chunks per thread, a system fence per block | 14.2 | 17.1 |

**Where the 12 µs go** (`--trace`: medians in µs after the rank's own doorbell, on each box's
clock):

| Event | µs |
|---|---|
| Neighbours' data arrives | 3.6–5.3 |
| Relays posted | 3.4–5.2 |
| Opposite rank's halves arrive | 8.0–8.8 |
| All six flags in | 8.8–9.2 |
| Last arrival → next doorbell | 3.3–3.7 |

The last interval is all GPU: notice the flag, reduce from host memory, finish, launch the next
kernel, copy in, publish. The sampling all-gather of (value, index) rows takes 8.1 µs. Two hops of ~4.4 µs each are the floor of this algorithm. The GPU side is
where fusion helps.

**Single box, no network.** GPU → proxy → GPU takes 3.1 µs at 64 B and 3.9 µs at 10 KB. Other
costs:

- an empty graph node: 0.5 µs;
- ibv_post_send: 0.11–0.14 µs per call;
- per thread on the GPU: ld.acquire.sys of host memory 0.43 µs, st.release.sys 0.32 µs,
  fence.acq_rel.sys 0.28 µs, fence.acq_rel.gpu 0.16 µs.

**Large payloads** (bf16, cap 4 MiB, 16 blocks): the bulk all-reduce against cap-sized all-exchange
all-reduces in a row, and an all-gather of a quarter of the bytes per rank (so its output is the
same size):

| bytes | bulk µs | GB/s | chained all-exchange µs | GB/s | all-gather µs | GB/s |
|---:|---:|---:|---:|---:|---:|---:|
| 64 K | 29.9 | 2.19 | 25.8 | 2.54 | 15.5 | 4.24 |
| 256 K | 51.7 | 5.07 | 64.6 | 4.06 | 26.8 | 9.78 |
| 1 M | 137.6 | 7.62 | 201.3 | 5.21 | 65.1 | 16.12 |
| 4 M | 429.4 | 9.77 | 755.0 | 5.56 | 204.8 | 20.48 |
| 16 M | 1819 | 9.23 | 3173 | 5.29 | 840 | 19.97 |
| 32 M | 3621 | 9.27 | 6349 | 5.29 | 1595 | 21.04 |

L0 caps the bulk path at 14.0 GB/s and the all-exchange at 8.2 GB/s. A 4 MiB chunk takes ~450 µs
against ~300 µs of L0 time. Without the one-deep pipelining, 32 MiB took 3738 µs. 32 blocks
instead of 16 change nothing (memory-bound GPU copies of ~75–105 µs per chunk). Two channels (two
`Ring`s, half the payload each, `ring_test bulk2`) are worse: 4.9 GB/s. The all-gather moves
1.5 × its per-rank bytes per link and direction, so it too runs at ~65 % of L0's bound; Engram's
largest prefill segments (6.5 MB per rank) take ~1.3 ms.

For prefill: two all-reduces per layer of a 10 KB residual per token, over the 20 encoder layers,
come to ~400 KB per prompt token. At 9.4 GB/s that is ~43 µs per token, a ceiling of ~23k tokens/s
if nothing overlaps (the bar is ~4.9k).

## Pipelined reduce-scatter send-buffer hazard

A pipelined reduce-scatter kernel rewrites its own send buffer while other blocks of its grid may still
be reading it. If a short last piece lets one block overwrite a chunk before every block has finished
reading, a rare wrong prefill can result (seen once as a single wrong first-token logprob). The fix
publishes a per-block completion flag after each block's reads (`wait_posted`), and `ring_test race`
forces the race window as a regression test. A broader audit of multi-block kernels checked for the
same hazard class.

## Hazards

- **Page cache vs CUDA on GB10.** CUDA context creation fails (`cudaFree(nullptr): out of memory`)
  when MemFree is low, even with 100+ GB MemAvailable in page cache. It happened on rank 2 with
  MemFree at 11 GB and at 0.9 GB while another job read the checkpoint. Start CUDA before reading
  big files, read weights with O_DIRECT (or drop them from the cache), and check MemFree in
  launchers.
- **A rank that dies at start-up** leaves the others waiting in the bootstrap until
  `Options::bootstrap_timeout_s` (default 600 s; ring_test uses 120 s). A rank that dies later
  leaves the others spinning in `wait_all`. Launchers must time out and `pkill -x`
  the survivors (run4.sh does). `ring_test` prints `describe()` and exits after 20–60 s.
- **A shared GPU slows every rank.** With another job on rank 2's GPU (the golden reference), the
  10 KB all-reduce took 34 µs instead of 12. The ring runs at the pace of its slowest box, so the
  engine must own all four GPUs and the proxies' cores (5–8).
- **CPU idle states** take up to 433 µs to exit (docs/engram.md). Proxies spin on pinned X925 cores
  and only back off after 1 s without traffic.
- **L0 is 100G**, and each PCI domain is PCIe Gen5 x4 (~13.6 GB/s). Bulk traffic is bound by L0.
- **AArch64 ordering.** Four rules keep data and flags in order:
  - the proxy reads the doorbell with an acquire load and issues `dmb osh` before posting (NCCL
    needed a fence patch on these CPUs);
  - the GPU publishes with a system-scope release after the data;
  - received data is read with `ld.global.cv`, so no stale line from the parity buffer's previous
    use is served;
  - the integrity test checks payloads, not just flags.
- **Co-residency.** A kernel that waits must have at most 48 blocks (one per SM) or it deadlocks.
  The collectives use 1–48 blocks of up to 1024 threads.
- **Readers inside the grid.** A pipelined kernel that rewrites its own send buffer must know that
  every block of its grid is done reading it, not only that the ring is. A short last piece put one
  block's copy on another block's reads: a rare wrong prefill, fixed (`wait_posted`;
  [the hazard](#pipelined-reduce-scatter-send-buffer-hazard)).
- **cudaHostAlloc** memory reads 25 % slower on the GPU than cuMemCreate host-NUMA memory.
- **perftest** servers listen on 0.0.0.0 unless given `--bind_source_ip` (`micro/ring_bw.sh` passes
  it).

## Design notes

- One proxy thread per rank (core 5) drives all four QPs, not one thread per port. Posting costs 0.13 µs,
  and a single thread keeps the relay ordering rule (the opposite direction's CQE) free of locks.
- Buffers are cuMemCreate host-NUMA memory, not cudaHostAlloc: the same registration, faster reads.
- Each neighbour gets two RC QPs, one per PCI domain; the halves of a contribution travel on both.
- Reduce-scatter and the bulk all-reduce were added for large payloads.

## Open

- The bulk path reaches ~65 % of L0's bound. With fusion its copies mostly disappear; finer
  chunks within a reduce-scatter (relay cut-through) would shorten the two-hop store-and-forward.
- Programmatic dependent launch in the decode graph could hide part of the 3.2–3.6 µs GPU side.
- Relay cut-through (forwarding part A in pieces) would save ~0.4 µs at 10 KB.
- The engine needs a watchdog around steps (describe, then exit): a dead peer is otherwise a hang.
- What could stall one block of a prefill's reduce-scatter for ~0.17 ms, the race's natural window,
  is not known; the diagnostic meant to measure it hung the engine
  . That hang is left
  open, since the audit of the hazard class does not point at it.
