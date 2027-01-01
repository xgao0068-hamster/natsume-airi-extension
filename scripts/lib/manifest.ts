/**
 * A local mirror of the version-2 extension manifest rules of AIRI v0.16.2 and v0.17.3.
 *
 * The official schema lives in the private `plugin-sdk` package of the AIRI
 * repository (`packages/plugin-sdk/src/plugin-host/shared/types.ts` at commit
 * `1dc683776`, unchanged in v0.17.3 at `4ae0e614c`). That package is not published, so this repository keeps its own
 * copy of the rules the host applies. The mirror checks the same main rules:
 * unknown fields are rejected, `version` is an exact semantic version,
 * `engines.airi` is a valid range, and each declared runtime has an entrypoint.
 * It is looser than the host for `kits` (the exposure policy is not checked) and
 * for the `metadata` of a permission. This extension uses neither.
 *
 * Use it before a build and before an install. When a new AIRI version changes
 * the schema, change this file and its test together.
 */
import semver from 'semver'
import {
  array,
  boolean,
  check,
  literal,
  maxLength,
  minLength,
  optional,
  picklist,
  pipe,
  record,
  regex,
  safeParse,
  strictObject,
  string,
  trim,
  union,
  unknown,
  number,
} from 'valibot'
import type { InferOutput } from 'valibot'

const runtimes = ['electron', 'node', 'web'] as const

function isExactSemanticVersion(version: string): boolean {
  const parsed = semver.parse(version)
  if (!parsed)
    return false
  const build = parsed.build.length > 0 ? `+${parsed.build.join('.')}` : ''
  return `${parsed.version}${build}` === version
}

const localizable = union([
  string(),
  strictObject({
    fallback: optional(string()),
    key: string(),
    params: optional(record(string(), union([string(), number(), boolean()]))),
  }),
])

const permissionFields = {
  key: pipe(string(), trim(), minLength(1)),
  label: optional(localizable),
  reason: optional(localizable),
  required: optional(boolean()),
  metadata: optional(record(string(), unknown())),
}

function permissionList<const T extends readonly [string, ...string[]]>(actions: T) {
  return optional(array(strictObject({
    ...permissionFields,
    actions: pipe(array(picklist(actions)), minLength(1)),
  })))
}

const permissions = strictObject({
  apis: permissionList(['invoke', 'emit']),
  capabilities: permissionList(['wait', 'snapshot']),
  pipelines: permissionList(['hook', 'process', 'emit', 'manage']),
  processors: permissionList(['register', 'execute', 'manage']),
  resources: permissionList(['read', 'write', 'subscribe']),
})

const entrypoint = pipe(string(), trim(), minLength(1))

const exactVersion = pipe(
  string(),
  trim(),
  minLength(1),
  check(isExactSemanticVersion, 'Use an exact semantic version such as 1.0.0.'),
)

const versionRange = pipe(
  string(),
  trim(),
  minLength(1),
  check(value => semver.validRange(value) !== null, 'Use a valid semantic version range.'),
)

const extensionId = pipe(
  string(),
  trim(),
  minLength(1),
  maxLength(255, 'Use at most 255 ASCII characters for an extension id.'),
  regex(/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/, 'Use a file-safe lowercase extension id.'),
  check(
    id => !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(id),
    'Do not use a Windows reserved device name as an extension id.',
  ),
)

const entrypoints = pipe(
  strictObject({
    default: optional(entrypoint),
    electron: optional(entrypoint),
    node: optional(entrypoint),
    web: optional(entrypoint),
  }),
  check(value => Object.values(value).some(Boolean), 'Define at least one extension entrypoint.'),
)

const kitName = pipe(string(), trim(), minLength(1))

const kits = strictObject({
  provides: optional(array(strictObject({
    id: kitName,
    version: exactVersion,
    exposure: unknown(),
  }))),
  uses: optional(array(strictObject({
    id: kitName,
    version: versionRange,
    optional: optional(boolean()),
  }))),
})

export const extensionManifestSchema = pipe(
  strictObject({
    manifestVersion: literal(2),
    kind: literal('manifest.extension.airi.moeru.ai'),
    id: extensionId,
    version: exactVersion,
    engines: strictObject({
      airi: versionRange,
      runtimes: pipe(
        array(picklist(runtimes)),
        minLength(1),
        check(list => new Set(list).size === list.length, 'Declare each extension runtime once.'),
      ),
    }),
    entrypoints,
    permissions,
    kits: optional(kits),
  }),
  check(
    manifest => manifest.engines.runtimes.every(runtime => manifest.entrypoints[runtime] || manifest.entrypoints.default),
    'Define an entrypoint for every declared runtime.',
  ),
)

export type ExtensionManifest = InferOutput<typeof extensionManifestSchema>

export interface ManifestDiagnostic {
  /** Dot-separated path to the invalid field, or `<root>` for the manifest itself. */
  path: string
  message: string
}

export type ManifestParseResult
  = | { success: true, manifest: ExtensionManifest }
    | { success: false, diagnostics: ManifestDiagnostic[] }

/** Parses an untrusted manifest value. The result never throws. */
export function parseManifest(value: unknown): ManifestParseResult {
  const result = safeParse(extensionManifestSchema, value)
  if (result.success)
    return { success: true, manifest: result.output }
  return {
    success: false,
    diagnostics: result.issues.map(issue => ({
      path: issue.path?.map(item => String(item.key)).join('.') || '<root>',
      message: issue.message,
    })),
  }
}

/** Parses manifest text. A syntax error is reported as a diagnostic at the root. */
export function parseManifestText(text: string): ManifestParseResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return { success: false, diagnostics: [{ path: '<root>', message: 'The manifest is not valid JSON.' }] }
  }
  return parseManifest(value)
}

export function formatDiagnostics(diagnostics: ManifestDiagnostic[]): string {
  return diagnostics.map(item => `${item.path}: ${item.message}`).join('; ')
}

/** Resolves the entrypoint the host uses for one runtime: the runtime entry, then `default`. */
export function resolveEntrypoint(manifest: ExtensionManifest, runtime: (typeof runtimes)[number]): string | undefined {
  return manifest.entrypoints[runtime] ?? manifest.entrypoints.default
}
