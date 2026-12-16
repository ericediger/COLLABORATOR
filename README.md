<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/collaborator-dark.png">
    <img src="public/brand/collaborator-light.png" width="520" alt="Collaborator">
  </picture>
</h1>

**Collaborator 0.5.2** gives two authors the same assignment, system prompt and reference files. By default, GPT and Claude draft independently, review each other’s work and refine a shared answer. A version earns **Jointly approved** only when both endorse that exact text.

**You break ties.** Before you give the authors a ruling or keep a version with reservations, you can [ask Gemini to explain the disagreement](#gemini-as-facilitator).

## Run from source

Install Node.js 22.16 or newer and Git. You can try the workflow without API keys.

```sh
git clone https://github.com/ericediger/COLLABORATOR.git
cd COLLABORATOR
npm ci --ignore-scripts
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317) and select **Try a practice run**. Keep the terminal open. Press **Control+C** to stop the server. Closing the browser leaves the service and any work running.

After installing dependencies, you can also use `node scripts/launch.js` to open the browser automatically. The included launchers are `Start Collaborator.command` for macOS, `Start Collaborator.cmd` for Windows and `start.sh` for Linux. Windows and Linux have not been tested for this release. Node 22 may print an experimental SQLite warning.

## Run a portable Mac build

If you have a packaged Apple silicon build, unzip it into a writable folder, keep the folder together and double-click **Start Collaborator.command**. The unsigned build includes Node.js and the document readers. It starts with an empty workspace. Only run one copy on a given port and refresh any browser tabs left open across a restart.

## First run

1. Choose **Try a practice run** for a demonstration with fixed sample text. Practice makes no provider requests and costs nothing.
2. Open **API keys · app settings** for a live run. Save an OpenAI key and an Anthropic key. Add a Gemini key only if you want live [facilitator chat](#gemini-as-facilitator). **Check connection** checks catalog access. A catalog response alone cannot verify generation permissions.
3. Add an optional **System prompt**. Use **Save** to name it or set a workspace default. **Saved prompts** lets you reuse or remove one. Both authors receive the same system instructions plus the rules for their current step.
4. Add **References** by dropping files, pasting text or choosing a project library. Check the files you want both models to see. Leave **Web research** off to work from the supplied material.
5. Enter **Your prompt** and choose **Start collaboration**. **Save for later** creates a run without starting any paid requests. Advanced settings include a title, evaluation criteria, models, rates, workflow and round limit.

New setups use the following pair, including repeat runs and Quick bounce. Choose the model names to edit them. **Restore preferred pair** resets both. **Use previous pair** is available on repeats with supported authors.

| Author | Model | API identifier | Effort sent |
| --- | --- | --- | --- |
| A | [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) · Max | `gpt-6.3-astra` | `reasoning.effort = max` |
| B | [Claude Fable 5.2](https://platform.claude.com/docs/en/models/fable-5-2/overview) · Extra | `claude-fable-5-2` | [`output_config.effort = xhigh`](https://platform.claude.com/docs/en/build-with-claude/effort) |

The model menus also include previous choices, account lookup and custom API IDs. Other models need structured JSON output support. Custom IDs default to provider effort. Access depends on your API account. If a new run encounters a missing key or an explicit HTTP 401 on its initial authentication check, it stops before sending either model the prompt. Update the key, check the connection and select **Resume / retry**. Providers may restrict model lookup separately, so other lookup failures allow the actual requests to proceed.

## Gemini as facilitator

Open **Facilitator** during a run to talk through a decision with **Gemini 3.8 Flash**. It can explain each author’s position, point out gaps in the evidence and help you phrase a ruling. Gemini has no vote and cannot approve a draft.

Suppose the draft says a new process will cut costs by 20% and one reviewer objects.

1. In **Question or guidance**, type “Why is the reviewer questioning the 20% figure?” and choose **Ask facilitator**. Gemini might point out that the study measured time saved, while the draft claims a financial saving. The app keeps this exchange out of the authors’ instructions. A paused run stays paused.
2. After checking the study, type “Report the 20% time saving. Remove the claim about costs.” Choose **Send to both & continue**. The app sends your exact words to both authors, answers any pending decisions and resumes work. You can do this without a Gemini key.

If you see **Technical problem · no ruling requested**, try asking “Which step failed, and what work is saved?” Gemini can explain the recorded status. You choose when to **Resume / retry**.

Each live question sends Google the chat history and a snapshot of the run. This includes the brief, criteria, clarifications, current shared draft, reviews, discussion, saved research, pending decisions and recent request status. These can contain details from your files. Gemini can read saved research but cannot start a search. The run’s cost estimate excludes facilitator chat.

## What happens after Start

**Thorough review** is the default. Both authors draft without seeing the other’s answer. Each critiques the peer draft and then revises its own work. One author assembles a shared version. Both review it independently, without access to each other’s current decision. Each review is bound to a version ID and a SHA-256 digest of the draft. Revisions require fresh approval.

Ordinary disagreements lead to a discussion, responses to each other’s positions, a revised synthesis and another pair of independent reviews. The author responsible for synthesis alternates on ordinary rounds. **Quick bounce** skips the initial critique and revision stages, excludes references and search, and retains shared synthesis and independent review.

A run normally pauses for your judgment if a material dispute survives discussion, a draft repeats an earlier version, the same objection recurs in consecutive reviews, or the synthesis limit is reached without agreement. The default is **three shared versions**. You can choose 1–10 before starting. Repetition checks compare normalized text. Rephrased objections may only trigger the round limit. Essential missing information can prompt a clarification earlier.

| At a dispute | Result |
| --- | --- |
| **Apply ruling & review** | Your instruction goes to both models. They produce and independently review a revised version. |
| **Allow one more round** | Authorize one additional synthesis with two reviews. Remaining objections come back to you. |
| **Use this version…** | Confirm the exact text and record your reason. The outcome is labeled **User-directed**. The original votes and remaining reservations are preserved. This makes no provider call. |

**Final answer** shows the output and both reviewers’ positions. **What changed** collects summaries and the handling of peer suggestions. **Disagreements** tracks objections, rulings and subsequent versions. **Full history** includes the underlying inputs and process record. Copy takes only the answer text. The agreed Markdown export preserves the approved text. The user-directed export appends your reason and the outstanding reservations. A separate export can include the process record. Agreement is a review outcome. Check important claims independently.

## Following a run

The progress panel shows the current stage and one animated bar per active author. Each timer measures the current request. The footer shows total active time, counting parallel work once. The bars show activity without estimating how much generation remains.

- **Awaiting reply** means the request has started. **Connected** means the provider opened the response. **Receiving reply** means text has started arriving. Only a complete, validated reply turns the bar green.
- If one request is interrupted, the other can still finish. The interrupted request stays visible. Once requests settle, **Resume / retry** requests only the unfinished work. An interrupted provider may still charge for its attempt.
- If the browser loses contact with the app, the timers freeze and a reconnecting message appears. When contact returns, the timers catch up. Reloading returns to the last viewed session in this tab without resubmitting the prompt.

New standard runs use [OpenAI streaming responses](https://developers.openai.com/api/docs/guides/streaming-responses) and [Anthropic streaming](https://platform.claude.com/docs/en/build-with-claude/streaming). The browser only receives simple activity labels during generation. Partial model text and private reasoning stay out of the progress panel and run history.

### If a previous attempt timed out

Look at the server version in the sidebar. A refreshed browser can load new interface files while an older server process is still active. After installing an update, wait for outstanding requests to settle, stop the previous service with Control+C and open **Start Collaborator.command** again. Refresh the browser and verify **0.5.2** or later before resuming.

Open the saved session. The interruption message records the previous attempt. **Resume / retry** sends only the unfinished requests in that step and continues the workflow automatically. Failed requests without reported usage may still be billed. The app never retries those automatically.

For standard runs, version 0.5.2 uses a dedicated HTTP connection pool for generation and research. It disables the [default five-minute header and body timeouts](https://github.com/nodejs/undici/blob/v7.30.5/docs/docs/api/Client.md#parameter-clientoptions) for these calls. A long interval without data can occur before a model writes its response. **Stop** still cancels the local request. Connection setup limits, provider limits and other network interruptions can still apply.

## Continuing work

- **New run from this brief** creates a linked setup, preserves the selection from the same project and leaves the earlier run intact. Files added later stay unselected. A different library starts with no files selected. Review your choices before starting. Search is off again.
- The run’s **System prompt** control edits session defaults for future runs. A repeat uses the session default, and editing it in the new setup supplies an override for that run. Existing requests retain their original instructions.
- **Pause** lets in-flight requests settle and prevents new ones. **Stop** attempts to cancel outstanding requests. Providers may still charge for completed work. **Give direction** records a clarification and requests fresh work on the affected step.
- Failures pause for explicit retry. Successful peer work is retained. An interrupted response cannot approve a draft. On restart, unfinished requests become unknown and the session pauses without replaying them.
- Earlier two-candidate sessions keep their original review and selection history. **Continue toward one agreed output** prepares an explicit conversion and pauses before new requests. Older Gemini author sessions can still be read or exported. Choose supported authors on a new run to continue.

## Requests and charges

Thorough review usually takes nine generation requests for first-pass agreement. Quick bounce takes five. An ordinary additional round adds seven, including four discussion requests. A specific human ruling or one-round extension normally adds three. Retries, clarifications, search and chat can add more. The round limit only bounds automatic synthesis. New runs have no separate dollar ceiling.

The footer shows request counts, reported tokens, active time and estimated token charges. Parallel requests count once toward elapsed active time. The default models have editable standard rates of $8 per million input tokens and $40 per million output tokens. Check current provider rates and account terms. Estimates exclude search fees, facilitator chat, discounts, special tiers and usage the provider did not report. A failed or interrupted request can still incur charges.

The app sends the supplied material without automatic summarization or truncation. Context and output limits still apply. OpenAI requests use `store: false` and omit an app output cap. Anthropic requests use streaming and a model-specific `max_tokens` allowance. Older sessions can retain earlier request, input, output, spending and retry limits. Removing legacy limits does not start generation.

## Projects and files

Upload directly to create a project named after the first file, or use **Project library** to choose or name a project. A readable new upload starts selected. Unsupported types are marked **Stored only**. **Details** previews the extracted input. The originals are stored locally and available to download. Runs retain their file IDs and checksums. A file used by a saved run cannot be deleted from the library.

Supported inputs include PDF, PNG, JPEG, GIF, WebP, UTF-8 text, Markdown, CSV, TSV, JSON, XML, HTML, YAML and common source files. Images and PDFs go through native provider inputs. Check provider limits for page counts, image size, animation and encrypted documents. Shared references are distinct from the system prompt.

Word (DOC, DOCX) and Excel (XLS, XLSX, XLSM, XLSB) are processed locally as text. Word extraction can include tables, notes, comments, headers, footers and text boxes. Sheets can include hidden tabs, addresses, formulas, cached values, names and comments. The readers do not run macros, resolve external links or recalculate formulas. Supply a PDF or images for visual formatting, charts and embedded pictures. Previously stored Office files can be processed with **Read file**.

Files are limited to 10 MB each, images to 5 MB and projects to 100 MB. Each run can include up to 20 files totaling 20 MB. Extracted text is limited to 500,000 characters per file. Office readers run in a worker with a 20-second timeout, heap and ZIP expansion limits and an empty inherited environment. This is a resource limit, not a security sandbox. Readers include [word-extractor](https://github.com/morungos/node-word-extractor) and [SheetJS CE](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/).

## Search and privacy

**Web research** is optional for Thorough review. Both providers receive the brief, criteria, instructions, clarifications and selected materials for hosted search. Their reports and provider-supplied source links are shared before drafting. Claude search can continue a paused response up to three times. Missing sources and search errors interrupt the run. An unfinished run can enable or refresh research from the facilitator panel. Resume explicitly to gather evidence and obtain fresh reviews.

The browser talks to a local Node service. Live inference sends the relevant prompts, references, drafts and reviews to the selected providers. Their retention and account terms apply. In particular, review [Fable 5.2 data retention](https://platform.claude.com/docs/en/models/fable-5-2/overview) before sending sensitive material. Its stated retention period is 30 days. Avoid putting secrets in normal prompt or document content.

**Save for all sessions on this computer** keeps existing local key behavior. Remembered keys are in `data/credentials.json`, unencrypted with file mode `0600`. Uncheck the box for memory-only storage until exit. The service also accepts `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` in the environment or `.env`. Removing an override may reveal a configured environment fallback. Saved keys stay out of browser responses and workspace exports.

By default the server listens on `127.0.0.1:4317`. `PORT` and `COLLABORATOR_DATA_DIR` can change the port and storage directory. Setting `HOST=0.0.0.0` with a comma-separated `COLLABORATOR_HOSTS` list enables access using those addresses on your network. The app has no multi-user login. Anyone who can reach an allowed address can use the workspace and spend credits. Keep access on a trusted network. Avoid public tunnels and proxies.

## Backup and restore

Use **Workspace backups → Back up workspace** to save a JSON file containing sessions, prompts, history, original documents, extracted content and selections. Keep it private. Backups are unencrypted. **Import workspace** restores sessions and projects as separate copies and pauses unfinished work. Named prompts are added without overwriting a local prompt of the same name. Destination defaults and credentials remain separate.

Version 1 and 2 backups are accepted. Imports support up to 500 sessions and 200 MB. For a larger move, stop the service before copying its whole data folder, including any SQLite sidecar files. A whole-folder copy can include saved keys.

## Development and portable builds

```sh
npm test
npm run check
node scripts/package.js
```

Tests use temporary databases, loopback ports and simulated model responses. The check command verifies JavaScript syntax and checks for dynamic evaluation. The package script builds a fresh folder under `release/<version>/` with launchers, source, tests, locked dependencies, the host’s Node executable and license. It exercises bundled SQLite and reads a sample workbook. A subsequent build uses a separate folder to avoid overwriting a workspace inside an earlier build. Use a clean dependency install and a matching Node distribution license when building for another runtime.
