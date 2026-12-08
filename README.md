# dsh-minimax-quota

English | [中文](README.zh.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Desktop plugin that keeps the MiniMax coding plan quota in view: the used share of the rolling 5-hour window and of the weekly window, shown as a pill under the composer.

```
MiniMax 5h 41% · week 25%
```

## Features

- A pill under the composer (`conversation.composer.dock`) with both windows; it appears only while the session's model is a MiniMax model.
- Click the pill for a popover: one progress bar per window, `used xx% · resets in …` on one line, last update time, and a **Refresh** button.
- Three tiers on the bar fill — green below 20%, yellow from 20%, red from 50% — taking the worse of the two windows. Text stays neutral.
- Refreshes every 5 minutes; a manual refresh skips the Host cache.
- The MiniMax API key never reaches the browser: the Host half calls the quota endpoint and the page only reads the numbers back.

## Requirements

- DeepSeek Harness `>=0.2.2-rc.5` (declared in `engines.dsh`).
- A MiniMax API key: `MINIMAX_CN_API_KEY` (China) or `MINIMAX_API_KEY` (international), configured in **Settings → Models** or the environment.

## Install

### From a plugin market index

This repository ships an index that any DSH user can add:

```
https://raw.githubusercontent.com/Theworld7/dsh-minimax-quota/main/market/index.json
```

In DSH open **Plugins → Discover → Add index source**, paste the URL, then install **MiniMax quota** from the list.

### From Git

**Plugins → Add plugin**, then one of:

```
github:Theworld7/dsh-minimax-quota
https://github.com/Theworld7/dsh-minimax-quota
```

A Git install reads the sources directly; this package has no build step, so nothing has to be prepared.

### From a local directory

**Plugins → Add plugin** and pick a clone of this repository, or:

```sh
dsh plugin add /path/to/dsh-minimax-quota
```

## Usage

| Action | Result |
| --- | --- |
| Click the pill | Open or close the popover |
| **Refresh** in the popover | Query again, skipping the Host cache |
| Idle | Refresh every 5 minutes |
| `Esc`, an outside click, or activating another control | Close the popover |

The pill shows `MiniMax …` while the first read is in flight and `MiniMax n/a` when no quota could be read; the popover states the reason — for example that no API key is configured.

## How it works

| File | Role |
| --- | --- |
| `index.js` | Host half: credential lookup, `GET {base}/v1/token_plan/remains`, a 5-minute cache, and `POST /plugins/dsh-minimax-quota/quota` behind the `connection.requestRejection()` trust fence |
| `client.js` | Client half: the pill and popover, locale dictionaries, styles, slot registration |
| `cordis.patch.yml` | Inserts the `dsh-minimax-quota` plugin row |
| `locale/*.json` | Title and description shown in Plugin Manager |
| `icon.svg` | Plugin icon |
| `market/index.json` | A plugin market index for this repository |

Credentials are tried in order: the environment variable, then `ctx.credentials.resolve('MINIMAX_CN_API_KEY' | 'MINIMAX_API_KEY')` (the reference configured in Models settings), then the stored `llm-pi-ai/<provider>` record. A rejected key falls through to the next candidate, so a rotated key is not masked by a stale record. `minimax-cn` keys are sent to `api.minimaxi.com`, `minimax` keys to `api.minimax.io`.

The endpoint reports the **remaining** share; the plugin shows `100 - remaining`, as the MiniMax console does.

## Publishing notes

DSH has no official index and does not scan GitHub; a plugin is discoverable only when an index lists it. This repository is laid out so that both the reference generator and a hand-written index can list it:

- `package.json` declares `dsh.bundle.patch`, `dsh.client`, `engines.dsh`, `exports` (`./client`, `./locale/*.json`, `./icon`) and `files`, and it does **not** set `"private": true` — the reference generator skips private packages.
- Versions are tagged `vX.Y.Z`; `market/index.json` pins each version to a commit SHA, as the index format requires.
- To list this plugin in your own index, add an entry with `"source": { "type": "git", "url": "https://github.com/Theworld7/dsh-minimax-quota", "commit": "<40-hex sha>" }`.
