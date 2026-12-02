# Prasanna's Control Center

All Control Center code lives in this folder, alongside the repository's `xbar/` integration.

```text
web-app/
├── backend/   # FastAPI API, registry, jobs, library reader, built frontend
└── frontend/  # React, Vite, and TypeScript source
```

The backend imports agent implementations from `agb/src/ab/`; it does not duplicate agent logic.
The `agb serve` command is a small launcher bridge that loads this folder from an editable checkout.

## Build

```bash
cd web-app/frontend
pnpm install
pnpm build
```

The production build is written to `web-app/backend/static/`.

## Run

```bash
cd agb
uv sync
uv run agb serve
```

Agent configuration is shared with xbar and other checkouts through
`~/.agb/.env`. To initialize it from the example:

```bash
mkdir -p ~/.agb
cp agb/.env.example ~/.agb/.env
```

## Azure OpenAI without Ollama

Text uses Azure OpenAI with Entra authentication. Reads can use the same
deployment for optional, explicitly approved cloud assessments; local Reads
search does not require a model. Ollama is not required for either workflow.

Run `az login`, then set these values in `~/.agb/.env`:

```dotenv
AB_AZURE_OPENAI_ENDPOINT=https://your-resource.services.ai.azure.com
AB_AZURE_OPENAI_DEPLOYMENT=gpt-5-mini
AB_AZURE_OPENAI_API_VERSION=2024-10-21
```

Use an API version supported by the deployment, not its model release date.
GPT-5 and o1/o3/o4 deployment names use `max_completion_tokens` without a
temperature parameter. Other deployment names retain the standard Text
parameters. Text allocates at least 4,000 completion tokens, scaling with the
input's UTF-8 byte length plus a 2,000-token reasoning allowance, up to 32,768.
Reasoning tokens share this budget with visible output. Empty or incomplete
responses are reported as errors, never returned as successful partial edits.
If the limit is still reached, split the text into smaller sections.
No API key is needed. The signed-in identity needs inference access to the
resource; sign in again if Azure credentials expire.

The current dashboard reports overall health as degraded when Ollama is absent,
even when Azure-backed Text and Reads are working.

## Keep running on macOS

Use a per-user LaunchAgent to start after login and restart after process exits.
It runs while the user is logged in, not while the Mac is asleep or powered off.
Keep this editable checkout and its virtual environment at the configured paths.

Create `~/Library/LaunchAgents/com.agent-box.control-center.plist` with:

- Label: `com.agent-box.control-center`
- ProgramArguments: the absolute path to `agb/.venv/bin/agb`, `serve`,
  `--port`, `4747`
- WorkingDirectory: the absolute repository root
- EnvironmentVariables/PATH: include the directory containing `az` (normally
  `/opt/homebrew/bin` on Apple Silicon), plus `/usr/bin:/bin:/usr/sbin:/sbin`
- RunAtLoad and KeepAlive: `true`
- ThrottleInterval: `10`
- StandardOutPath and StandardErrorPath: absolute log paths under `~/.agb/logs`

Create the log directory before loading the service. Plist paths must be
absolute; `~` and shell variables are not expanded inside plist values.

```bash
mkdir -p ~/.agb/logs
plutil -lint ~/Library/LaunchAgents/com.agent-box.control-center.plist
launchctl bootstrap "gui/$(id -u)" \
  ~/Library/LaunchAgents/com.agent-box.control-center.plist
```

Useful commands:

```bash
# Inspect
launchctl print "gui/$(id -u)/com.agent-box.control-center"
curl http://127.0.0.1:4747/api/health

# Restart after Python/configuration changes
launchctl kickstart -k "gui/$(id -u)/com.agent-box.control-center"

# Stop and unload (bootstrap again to re-enable)
launchctl bootout "gui/$(id -u)" \
  ~/Library/LaunchAgents/com.agent-box.control-center.plist
```

After a frontend change, rebuild using the Build commands above and refresh the
browser. An existing bundled production UI can run without Node or pnpm installed.

## Connect Reads to Edge

Follow [the Reads setup](../agb/src/ab/agents/reads/README.md#edge-connection-macos)
to load `browser/reads-edge` as an unpacked extension, register its extension ID,
and explicitly choose a bookmark subtree. Installing the dashboard alone does
not grant bookmark access or start collecting pages.
