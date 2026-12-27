## [0.2.0]

### Changed

- The plugin is now named `web-tools` (was `irfan.web-tools`): its kind is `web-tools.tools` and its agent tools are
  in the `web_tools__tools` namespace. The npm package is `pi-roam-web-tools`.

## [0.1.0]

### Added

- `web_search` and `web_fetch` direct tools for the agents, through Tavily and Exa, with per-place switches.
- **Settings → This Pi → Web tools API keys**: save each provider's key into Pi's vault (owners only), or clear it;
  keys fall back to the login shell's `TAVILY_API_KEY` and `EXA_API_KEY`.
- Keys stay on the server (`WebKeys`); the worker only calls `WebTools`.
