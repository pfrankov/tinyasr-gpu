.PHONY: web sdk standalone serve model cli cpu linux windows amd cuda metal coreml wheel test test-cli test-web test-gpu test-speakers test-video test-search test-vendor
.DEFAULT_GOAL := web

# Compilation never downloads a model. Fetch only the language you intend to run.
LANGUAGE ?= ru
node_modules/.package-lock.json: package.json package-lock.json
	npm ci --no-audit --no-fund

web: node_modules/.package-lock.json
	npm run build

sdk: node_modules/.package-lock.json
	npm run sdk

standalone: node_modules/.package-lock.json
	npm run standalone

serve: web
	npm start

model: cli
	./target/release/tinyasr --lang $(LANGUAGE) --fetch

cli:
	cargo build --locked --release --features cli,cuda --bin tinyasr

cpu:
	cargo build --locked --release --no-default-features --features cli --bin tinyasr --target-dir target/cpu

# Keep the cross compiler local to this checkout and out of other builds.
target/cross/.ready: Makefile
	uv venv --python 3.12 --allow-existing target/cross
	uv pip install --python target/cross/bin/python cargo-zigbuild==0.25.0 ziglang==0.17.1
	touch $@

CARGO_HOME ?= $(HOME)/.cargo
linux windows: export RUSTFLAGS += --remap-path-prefix=$(CARGO_HOME)/registry/src=crates
linux windows: export PATH := $(CURDIR)/target/cross/bin:$(CURDIR)/target/cross/lib/python3.12/site-packages/ziglang:$(PATH)
linux windows: target/cross/.ready

linux:
	cargo zigbuild --locked --release --features cli,cuda --bin tinyasr --target x86_64-unknown-linux-gnu.2.31

# Ask Zig's COFF linker to derive the PE timestamp from the build content.
windows: export RUSTFLAGS += -C link-arg=-Wl,/Brepro
windows:
	cargo zigbuild --locked --release --features cli,cuda --bin tinyasr --target x86_64-pc-windows-gnu

# On Linux and Windows the portable binary includes the Vulkan backend.
amd: cli
	./target/release/tinyasr --backend amd tests/fixtures/ru.wav

# These targets install the pinned, platform-specific kernels in native/.venv.
cuda metal coreml:
	uv run --python 3.12 scripts/vendor.py $@

wheel:
	uv build --python 3.12 --wheel --out-dir target/wheels native

test:
	cargo fmt --check
	cargo clippy --locked --all-features --all-targets -- -D warnings
	cargo clippy --locked --lib --target wasm32-unknown-unknown -- -D warnings
	cargo test --locked --all-features
	node --test tests/*.test.mjs

test-cli: cli
	node tests/cli.mjs

test-web: standalone
	node tests/pages.mjs --with-models
	node tests/microphone-controls.mjs --standalone
	node tests/microphone.mjs
	node tests/microphone.mjs --standalone
	node tests/microphone.mjs --retry
	node tests/microphone-live.mjs
	node tests/microphone-hour.mjs
	node tests/preload.mjs --standalone
	node tests/cache.mjs
	node tests/browser.mjs --standalone
	node tests/sdk.mjs
	node tests/ranking-io.mjs
	node tests/live-sdk.mjs
	node tests/personal.mjs
	CPU=1 node tests/personal.mjs
	STANDALONE=1 node tests/personal.mjs
	node tests/automatic.mjs
	node tests/word-review.mjs
	node tests/word-choices.mjs
	node tests/refinement.mjs
	CPU=1 node tests/boundary-pass.mjs
	node tests/demo-wer.mjs
	node tests/processing.mjs
	node tests/parallel.mjs
	STANDALONE=1 node tests/drop.mjs
	STANDALONE=1 node tests/interface.mjs
	STANDALONE=1 node tests/player.mjs
	STANDALONE=1 node tests/motion.mjs
	PAGE_LANGUAGE=en node tests/interface.mjs
	PAGE_LANGUAGE=en node tests/player.mjs
	PAGE_LANGUAGE=en STANDALONE=1 node tests/long.mjs --example

# These checks require a hardware WebGPU adapter and a pinned Russian pack.
test-gpu: web
	TINYASR_MODELS_DIR="$${TINYASR_MODELS_DIR:-.cache}" node tests/gpu-flow.mjs
	node tests/live-encoder.mjs
	node tests/gpu-batch.mjs
	node tests/boundary-pass.mjs --sdk
	node tests/boundary-pass.mjs --loss
	node tests/speaker-batch.mjs

test-speakers: standalone
	node tests/streaming.mjs
	node tests/speaker-sdk.mjs
	node tests/speaker-web.mjs
	node tests/speaker-web.mjs --standalone
	node tests/speaker-recovery.mjs

test-search: standalone
	node --test tests/search.test.mjs
	node tests/search-recovery.mjs
	node tests/search.mjs
	node tests/search.mjs --standalone

# FFmpeg generates short local fixtures. The browser needs no external codec.
test-video: standalone
	node tests/video.mjs
	node tests/video.mjs --standalone
	node tests/video.mjs --sdk

test-vendor:
	cd native && .venv/bin/python -m unittest discover -s tests
