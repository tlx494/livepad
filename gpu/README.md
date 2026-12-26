# gpu/: the LivePad image worker on RunPod

LivePad's image generation can run on a RunPod serverless endpoint of your own. When nobody draws, it scales to zero workers. There is no Docker image to build. The worker is a public PyTorch image, plus a Python venv and the model weights on a network volume, plus the two Python files here carried in an environment variable.

Model: FLUX.2 klein 4B (`black-forest-labs/FLUX.2-klein-4B`, Apache 2.0) in diffusers 0.43.0, bf16, 4 steps, guidance 1.0. One model covers live options, refine and inpaint.

## What it is made of

| Resource | Settings |
|---|---|
| Serverless endpoint | Queue endpoint. GPU pools ADA_24 (RTX 4090) first, then AMPERE_24 (A5000/3090/L4 class). Min 0, max 1 worker. Idle timeout 300 s, execution timeout 60 s, init timeout 900 s. FlashBoot on. |
| Template | Seed template only. The endpoint keeps its own copy, made when the endpoint is created. Later edits to the template do not reach the endpoint (see Redeploy). |
| Network volume | 25 GB STANDARD in the endpoint's data centre. Holds `livepad/venv.tar` (390 MB) and `livepad/models/FLUX.2-klein-4B/` (about 16 GB). |

Copy `deployed.example.json` to `deployed.json` and fill in your own ids. The API key is `RUNPOD_API_KEY` in `~/.config/livepad/runpod.env` (chmod 600), never in the repo. The server reads the endpoint from `gpu.json` in the same folder: `{ "endpointId": "..." }`. Without that file LivePad uses RunPod's public image model and needs none of this.

## Costs (1 USD = 1.5162 AUD)

| Item | USD | AUD |
|---|---|---|
| RTX 4090 flex worker, per second of warm time | 0.000372 | 0.000564 |
| RTX 4090 flex worker, per hour | 1.34 | 2.03 |
| 24 GB Ampere flex worker (fallback), per hour | 0.75 | 1.14 |
| Network volume, 25 GB x US$0.07, per month | 1.75 | 2.65 |

RunPod bills a flex worker from boot until it stops: cold start, every job, and the 300 s idle tail after the last job. The server provider counts cost the same way (`WarmMeter` in `server/src/providers/runpod.ts`). The only cost with no drawing at all is the volume, about A$2.65 per month.

## Files

- `handler.py`: the worker. It has 4 modes: `generate`, `refine`, `inpaint`, `warmup`. At boot it starts copying the weights from the volume to local disk (8 threads, largest files first) before it imports torch and diffusers, so the copy and the imports overlap; then it loads them (about 4 s). Loading straight off the volume took 55 s. The first job on a worker reports the boot phases in `boot` (`pre_python_s`, `imports_s`, `copy_wait_s`, `load_s`, `container_age_s`).
- `imaging.py`: Pillow helpers for sizes, crop boxes, mask feathering, compositing with the edge colour matched to the ring outside the mask (no halo), and batched slot specs. Unit tests are in `tests/`.
- `deploy.py`: `status` (endpoint settings, env names only), `push` (send new worker code; `push --rev <commit>` sends the files as they were at a commit, which is the rollback), `template` (first deploy only). `push` records `pushedAt`, `pushedRev` and `version` in `deployed.json`.
- `tools/bundle.py`: packs `handler.py` and `imaging.py` into the base64 tar.gz that goes in `LIVEPAD_APP_B64`.
- `tools/bench.py`: Mac-side benchmark. Commands: `cold`, `ping`, `warm`, `sketches`. Results go to `out/c-bench.jsonl` and images to `out/c-*`.
- `tools/make_sketches.py`: draws the 10 test sketches.
- `tools/pod_smoke.py`: smoke test to run on a staging pod.
- `tools/coldstart.py`: one cold-start measurement (warmup job on a cold endpoint, `/status` and `/health` polled), appended to `out/r2b-coldstart.jsonl` with the boot phases.
- `tools/prove.py`: proves a pushed worker: one generate, one refine, one inpaint (mask mode, verified), then 3 batched slots in `loop` and `forward` mode.

## Worker input and output

```json
{"input": {"mode": "generate", "prompt": "...", "images": ["<b64 jpeg/png>", "..."], "seed": 1, "n": 1,
           "long_side": 768, "steps": 4, "ref_long_side": 512, "format": "jpeg", "quality": 85}}
```

- `refine`: the same fields. `images[0]` is the chosen option. Defaults are long side 1280, references at 768 and JPEG quality 95.
- `inpaint`: `image` is the crop to edit and `images` holds the references. The worker returns the edited crop. The server composites it inside the mask, so pixels outside the mask stay identical. A worker-side mask path exists for tests (`mask`, `verify`).
- `warmup`: loads the model and returns.
- Batched slots: `generate` with `prompts` and `seeds` lists (up to 4) returns one image per prompt. `batch_mode` `loop` (default from the server) runs them one after another in the job; `forward` runs one pipeline call with a list of prompts. On the 4090 both take about 1.1 s an image at 768 px; `forward` peaks at 19.7 GB against 18.6 GB.

The output has `images` (b64), `format`, `seeds`, `width`, `height`, `timings_ms`, `peak_vram_gb`, and `meta` (gpu, first_job_on_worker, load_ms, copy_ms, boot_s). On failure it has `error`.

## Check it

```sh
python3 -m unittest discover -s gpu/tests     # imaging helpers, no GPU
python3 gpu/deploy.py status
python3 gpu/tools/bench.py ping               # starts a worker if none is up
cd server && LIVEPAD_LIVE=1 npx vitest run test/providers/runpod.live.test.ts
```

## Redeploy worker code

`handler.py` and `imaging.py` ride in the endpoint env, so a code change needs no image and no pod:

```sh
python3 -m unittest discover -s gpu/tests
python3 gpu/deploy.py push
```

Roll back to an earlier worker with `python3 gpu/deploy.py push --rev <commit>`. After a push, prove it: `python3 gpu/tools/prove.py`.

`push` reads the endpoint env through the v2 API at `api.runpod.io/v2/serverless/<id>`. It swaps `LIVEPAD_APP_B64` and leaves every other variable as it was. RunPod then cuts a new release. A worker that is already running keeps the old code until it stops after the idle timeout.

## Rebuild the volume (new model, new Python packages)

You need this only if the volume is lost or the packages must change. They have not been run as one script.

1. Create a pod in the volume's data centre with the volume attached at `/runpod-volume`. Use image `pytorch/pytorch:2.14.1-cuda12.6-cudnn9-runtime` and a 4090 (about US$0.89/h on secure cloud). Name it `livepad-stage-*`.
2. Build the venv on the pod's local disk. pip into the network volume is very slow because the volume handles many small files badly.
   ```sh
   python -m venv --system-site-packages --without-pip /opt/lp/venv
   python -m pip --python /opt/lp/venv/bin/python install diffusers==0.43.0 transformers accelerate runpod safetensors huggingface_hub sentencepiece
   mkdir -p /runpod-volume/livepad && tar cf /runpod-volume/livepad/venv.tar -C /opt/lp venv
   ```
3. Download the weights. The repo is not gated. Large sequential writes to the volume are fast: 16 GB took about 15 s.
   ```sh
   /opt/lp/venv/bin/hf download black-forest-labs/FLUX.2-klein-4B --exclude flux-2-klein-4b.safetensors \
     --local-dir /runpod-volume/livepad/models/FLUX.2-klein-4B
   ```
   The excluded file is the single-file checkpoint. diffusers loads the split folders.
4. Run `tools/pod_smoke.py` on the pod. Then delete the pod straight away.

## Shut it all down

Delete the endpoint, then the template, then the network volume, in the RunPod console. That stops every charge.

To pause without deleting anything, set max workers to 0. The volume still costs about A$2.65 per month.
