# NaN Usage for Ulanzi D200

Displays the credits your nan.builders subscription has consumed, on a 196×196 D200 key: a header with the percentage of the billing period's credit allowance you have used, the three models that have consumed the most credits in the period with their share of the plan, a consumption bar and their credit figures, and the reset day with the credits you have left. A key press refreshes immediately; active configured keys also refresh every five minutes.

**Author:** Santiago Pérez

## Install and configure

1. Install Node.js 20 or newer.
2. Run `npm run check`, `npm test`, `npm run build`, and `npm run package`.
3. Import `com.ulanzi.nanusage.ulanziPlugin/package/com.ulanzi.nanusage.ulanziPlugin.zip` into UlanziStudio.
4. Add **NaN Usage** to a D200 key.
5. Enter a NaN API key in the Property Inspector password field.

The key requires Ulanzi D200 hardware and Ulanzi Studio 2.1.4 or later. It reads usage from the documented `GET https://api.nan.builders/v1/usage` endpoint with the configured API key sent as a Bearer token.

## Display

The header shows the percentage of the billing period's credit allowance you have used (`NaN - 30%`). The three models that have consumed the most credits in the period follow, each as the model name with its share of the plan right-aligned on that line (`19%`), a consumption bar sized by that percentage and the credits it has used underneath (`2647`). The three rows are percentages of the plan and add up to the header's figure (rounding aside). The bar and the share use a three-band colour scale: green up to 50%, amber from 51% to 80% and red from 81% to 100%. The last line shows the day the credits reset and the credits you have left (`RESET DEC 12 - 9808`).

The three rows are chosen automatically from the period's consumption: the models with the most credits, in descending order. The Property Inspector only stores the API key.

A warning background is used when 10% or less of the allowance is left. Compact states cover a missing API key, a frozen subscription, an unavailable credit balance, authentication and permission errors, rate limiting, timeout, network failure, malformed responses, and unavailable data. Press the key to retry.

## Security and API caveats

The plugin reads the documented `GET https://api.nan.builders/v1/usage` endpoint, which is stable. The per-model `credits.model_limits[]` block inside its response is an undocumented extension, and the normalizer treats it defensively: when it is missing or yields no usable model, the plugin falls back to the response's per-model totals for the billing period.

The API key is stored by UlanziStudio with the host-managed per-key settings; this plugin cannot guarantee that host storage is encrypted. The Property Inspector masks the input. The runtime sends the key only to `api.nan.builders` in the `Authorization` header. The API key is never logged and is never shipped in `dist/` or `package/`.

## Development commands

- `npm run check` validates package metadata, manifest identity, required package files, store metadata, source syntax, and template-residue rules.
- `npm test` runs the Node.js behavior tests.
- `npm run build` copies `src/plugin/` into the plugin `dist/` folder and writes no assets.
- `npm run assets` creates any missing PNG asset and skips every one that already exists, so authored artwork is never overwritten.
- `npm run package` runs check, tests, build, and creates the importable ZIP.

## Package ZIP install flow

After `npm run package`, open UlanziStudio and import `com.ulanzi.nanusage.ulanziPlugin/package/com.ulanzi.nanusage.ulanziPlugin.zip`. Add **NaN Usage** to a D200 key, configure the API key in the Property Inspector, then press the key to force an immediate refresh.

## License

This plugin is released under the MIT License. See [LICENSE](LICENSE) for the full text.
