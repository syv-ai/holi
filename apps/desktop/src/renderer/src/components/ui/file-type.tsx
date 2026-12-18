// ReUI: @reui/file-type (`npx shadcn@latest view @reui/file-type` shows the published source)
import type { ComponentProps, CSSProperties, ReactNode } from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/cn"
import { fileTypeIconSources, type FileTypeIcon } from "./file-type-icons"


type FileTypeCategory =
  | "archive"
  | "audio"
  | "code"
  | "design"
  | "document"
  | "empty"
  | "executable"
  | "file"
  | "folder"
  | "font"
  | "image"
  | "presentation"
  | "spreadsheet"
  | "video"

type FileTypeExtension = {
  category: FileTypeCategory
  color: string
  label?: string
  icon?: FileTypeIcon
}


const NEUTRAL =
  "text-zinc-500 [--file-type-fill:color-mix(in_oklab,currentColor_45%,white)] [--file-type-glyph:color-mix(in_oklab,currentColor_80%,black)]"
const YELLOW =
  "text-yellow-500 [--file-type-foreground:var(--color-yellow-950)]"

const CATEGORY_COLORS: Record<FileTypeCategory, string> = {
  archive: NEUTRAL,
  audio: "text-pink-600",
  code: "text-blue-600",
  design: "text-purple-600",
  document: "text-blue-600",
  empty: NEUTRAL,
  executable: NEUTRAL,
  file: NEUTRAL,
  folder: "text-violet-600",
  font: NEUTRAL,
  image: "text-violet-600",
  presentation: "text-amber-600",
  spreadsheet: "text-green-600",
  video: "text-blue-600",
}

const CATEGORY_ICONS: Record<FileTypeCategory, FileTypeIcon> = {
  archive: "zip",
  audio: "audio",
  code: "file",
  design: "image",
  document: "document",
  empty: "file",
  executable: "exe",
  file: "file",
  folder: "folder",
  font: "font",
  image: "image",
  presentation: "powerpoint",
  spreadsheet: "table",
  video: "video",
}

const CATEGORY_NAMES: Record<FileTypeCategory, string> = {
  archive: "Archive",
  audio: "Audio file",
  code: "Code file",
  design: "Design file",
  document: "Document",
  empty: "File",
  executable: "Application",
  file: "File",
  folder: "Folder",
  font: "Font file",
  image: "Image",
  presentation: "Presentation",
  spreadsheet: "Spreadsheet",
  video: "Video",
}

const FILE_TYPE_EXTENSIONS = {
  pdf: { category: "document", color: "text-red-600", icon: "pdf" },
  doc: { category: "document", color: "text-blue-600", icon: "word" },
  docx: { category: "document", color: "text-blue-600", icon: "word" },
  odt: { category: "document", color: "text-blue-600", icon: "word" },
  rtf: { category: "document", color: "text-blue-600", icon: "word" },
  pages: { category: "document", color: "text-amber-600" },
  txt: { category: "document", color: NEUTRAL, icon: "document" },
  md: { category: "document", color: NEUTRAL, icon: "markdown" },
  log: { category: "document", color: NEUTRAL, icon: "log" },
  mdx: { category: "document", color: YELLOW, icon: "mdx" },
  mdc: { category: "document", color: NEUTRAL, icon: "image" },
  eml: { category: "document", color: NEUTRAL, icon: "email" },
  srt: { category: "document", color: NEUTRAL, icon: "subtitles" },
  vtt: { category: "document", color: NEUTRAL, icon: "subtitles" },
  xls: { category: "spreadsheet", color: "text-green-600", icon: "table" },
  xlsx: { category: "spreadsheet", color: "text-green-600", icon: "table" },
  xlsm: { category: "spreadsheet", color: "text-green-600", icon: "table" },
  ods: { category: "spreadsheet", color: "text-green-600", icon: "table" },
  csv: { category: "spreadsheet", color: "text-teal-600", icon: "table" },
  tsv: { category: "spreadsheet", color: "text-teal-600", icon: "table" },
  numbers: { category: "spreadsheet", color: "text-green-600", label: "NUM" },
  parquet: { category: "spreadsheet", color: NEUTRAL, label: "PARQ", icon: "database" },
  sqlite: { category: "spreadsheet", color: "text-sky-600", icon: "database" },
  db: { category: "spreadsheet", color: NEUTRAL, icon: "database" },
  ppt: { category: "presentation", color: "text-amber-600", icon: "powerpoint" },
  pptx: { category: "presentation", color: "text-amber-600", icon: "powerpoint" },
  odp: { category: "presentation", color: "text-amber-600", icon: "powerpoint" },
  key: { category: "presentation", color: "text-blue-600", icon: "key" },
  deck: { category: "presentation", color: "text-fuchsia-600", icon: "powerpoint" },
  png: { category: "image", color: YELLOW, icon: "image" },
  jpg: { category: "image", color: "text-violet-600", icon: "image" },
  jpeg: { category: "image", color: "text-violet-600", icon: "image" },
  gif: { category: "image", color: "text-violet-600", icon: "image" },
  webp: { category: "image", color: "text-violet-600", icon: "image" },
  avif: { category: "image", color: "text-violet-600", icon: "image" },
  heic: { category: "image", color: "text-violet-600", icon: "image" },
  bmp: { category: "image", color: "text-violet-600", icon: "image" },
  tif: { category: "image", color: "text-violet-600", icon: "image" },
  tiff: { category: "image", color: "text-violet-600", icon: "image" },
  ico: { category: "image", color: "text-violet-600", icon: "image" },
  raw: { category: "image", color: NEUTRAL, icon: "image" },
  svg: { category: "image", color: "text-pink-600", icon: "svg" },
  jxl: { category: "image", color: "text-violet-600", icon: "image" },
  mp4: { category: "video", color: "text-blue-600", icon: "video" },
  mov: { category: "video", color: "text-blue-600", icon: "video" },
  avi: { category: "video", color: "text-blue-600", icon: "video" },
  mkv: { category: "video", color: "text-blue-600", icon: "video" },
  webm: { category: "video", color: "text-blue-600", icon: "video" },
  mpeg: { category: "video", color: "text-blue-600", icon: "video" },
  mpg: { category: "video", color: "text-blue-600", icon: "video" },
  wmv: { category: "video", color: "text-blue-600", icon: "video" },
  m3u8: { category: "video", color: "text-blue-600", icon: "audio" },
  mp3: { category: "audio", color: "text-pink-600", icon: "audio" },
  wav: { category: "audio", color: "text-pink-600", icon: "audio" },
  aac: { category: "audio", color: "text-pink-600", icon: "audio" },
  flac: { category: "audio", color: "text-pink-600", icon: "audio" },
  ogg: { category: "audio", color: "text-pink-600", icon: "video" },
  m4a: { category: "audio", color: "text-pink-600", icon: "audio" },
  aiff: { category: "audio", color: "text-pink-600", icon: "audio" },
  opus: { category: "audio", color: "text-pink-600", icon: "audio" },
  js: { category: "code", color: YELLOW, icon: "javascript" },
  jsx: { category: "code", color: YELLOW, icon: "react" },
  mjs: { category: "code", color: YELLOW, icon: "javascript" },
  ts: { category: "code", color: "text-blue-600", icon: "typescript" },
  tsx: { category: "code", color: "text-blue-600", icon: "react_ts" },
  html: { category: "code", color: "text-orange-600", icon: "html" },
  htm: { category: "code", color: "text-orange-600", icon: "html" },
  css: { category: "code", color: "text-purple-600", icon: "css" },
  scss: { category: "code", color: "text-pink-600", icon: "sass" },
  json: { category: "code", color: NEUTRAL, icon: "json" },
  xml: { category: "code", color: NEUTRAL, icon: "xml" },
  yaml: { category: "code", color: NEUTRAL, icon: "yaml" },
  yml: { category: "code", color: NEUTRAL, icon: "yaml" },
  sql: { category: "code", color: NEUTRAL, icon: "database" },
  py: { category: "code", color: "text-blue-600", icon: "python" },
  java: { category: "code", color: "text-orange-600", icon: "java" },
  php: { category: "code", color: "text-indigo-600", icon: "php" },
  rb: { category: "code", color: "text-red-600", icon: "ruby" },
  go: { category: "code", color: "text-cyan-600", icon: "go" },
  rs: { category: "code", color: "text-orange-600", icon: "rust" },
  c: { category: "code", color: NEUTRAL, icon: "c" },
  cpp: { category: "code", color: "text-blue-600", icon: "cpp" },
  h: { category: "code", color: NEUTRAL, icon: "h" },
  cs: { category: "code", color: "text-purple-600", icon: "csharp" },
  sh: { category: "code", color: "text-green-600", icon: "console" },
  rss: { category: "code", color: "text-orange-600", icon: "xml" },
  cjs: { category: "code", color: YELLOW, icon: "javascript" },
  mts: { category: "code", color: "text-blue-600", icon: "typescript" },
  vue: { category: "code", color: "text-emerald-600", icon: "vue" },
  svelte: { category: "code", color: "text-orange-600", icon: "svelte" },
  astro: { category: "code", color: "text-orange-600", icon: "astro" },
  graphql: { category: "code", color: "text-pink-600", label: "GQL", icon: "graphql" },
  gql: { category: "code", color: "text-pink-600", icon: "graphql" },
  prisma: { category: "code", color: "text-sky-600", icon: "prisma" },
  wasm: { category: "code", color: "text-indigo-600", icon: "webassembly" },
  map: { category: "code", color: NEUTRAL },
  kt: { category: "code", color: "text-violet-600", icon: "kotlin" },
  kts: { category: "code", color: "text-violet-600", icon: "kotlin" },
  swift: { category: "code", color: "text-red-600", icon: "swift" },
  dart: { category: "code", color: "text-teal-600", icon: "dart" },
  lua: { category: "code", color: "text-blue-600", icon: "lua" },
  r: { category: "code", color: "text-sky-600", icon: "r" },
  scala: { category: "code", color: "text-rose-600", icon: "scala" },
  ex: { category: "code", color: "text-purple-600", icon: "elixir" },
  exs: { category: "code", color: "text-purple-600", icon: "elixir" },
  hpp: { category: "code", color: "text-blue-600", icon: "hpp" },
  cc: { category: "code", color: "text-blue-600", icon: "cpp" },
  cu: { category: "code", color: "text-green-600", icon: "cuda" },
  ps1: { category: "code", color: "text-blue-600", icon: "powershell" },
  bat: { category: "code", color: "text-green-600", icon: "console" },
  bash: { category: "code", color: "text-green-600", icon: "console" },
  zsh: { category: "code", color: "text-green-600", icon: "console" },
  gradle: { category: "code", color: "text-cyan-600", icon: "gradle" },
  ipynb: { category: "code", color: "text-orange-600", icon: "jupyter" },
  env: { category: "code", color: NEUTRAL, icon: "tune" },
  toml: { category: "code", color: NEUTRAL, icon: "toml" },
  ini: { category: "code", color: NEUTRAL, icon: "settings" },
  conf: { category: "code", color: NEUTRAL, icon: "settings" },
  jsonc: { category: "code", color: NEUTRAL, icon: "json" },
  lock: { category: "code", color: NEUTRAL, icon: "lock" },
  git: { category: "code", color: "text-red-600", icon: "git" },
  ignore: { category: "code", color: NEUTRAL, icon: "git" },
  dockerfile: { category: "code", color: "text-blue-600", label: "DOCK", icon: "docker" },
  makefile: { category: "code", color: "text-green-600", label: "MAKE", icon: "makefile" },
  tf: { category: "code", color: "text-purple-600", icon: "terraform" },
  tfvars: { category: "code", color: "text-purple-600", icon: "terraform" },
  hcl: { category: "code", color: "text-purple-600", icon: "hcl" },
  proto: { category: "code", color: "text-blue-600", icon: "proto" },
  jsonl: { category: "code", color: NEUTRAL, icon: "json" },
  ndjson: { category: "code", color: NEUTRAL, icon: "json" },
  diff: { category: "code", color: NEUTRAL, icon: "diff" },
  patch: { category: "code", color: NEUTRAL, icon: "git" },
  pem: { category: "code", color: NEUTRAL, icon: "key" },
  crt: { category: "code", color: NEUTRAL, icon: "certificate" },
  zip: { category: "archive", color: NEUTRAL, icon: "zip" },
  rar: { category: "archive", color: NEUTRAL, icon: "zip" },
  "7z": { category: "archive", color: NEUTRAL, icon: "zip" },
  tar: { category: "archive", color: NEUTRAL, icon: "zip" },
  gz: { category: "archive", color: NEUTRAL, icon: "zip" },
  tgz: { category: "archive", color: NEUTRAL, icon: "zip" },
  bz2: { category: "archive", color: NEUTRAL, icon: "zip" },
  xz: { category: "archive", color: NEUTRAL, icon: "zip" },
  zst: { category: "archive", color: NEUTRAL, icon: "zip" },
  jar: { category: "archive", color: "text-orange-600", icon: "jar" },
  whl: { category: "archive", color: "text-blue-600", icon: "python-misc" },
  safetensors: { category: "archive", color: NEUTRAL, label: "SAFE" },
  gguf: { category: "archive", color: NEUTRAL },
  onnx: { category: "archive", color: NEUTRAL, icon: "onnx" },
  pt: { category: "archive", color: "text-red-600", icon: "pytorch" },
  fig: { category: "design", color: "text-purple-600", icon: "figma" },
  sketch: { category: "design", color: "text-amber-600", icon: "sketch" },
  psd: { category: "design", color: "text-sky-600", icon: "adobe-photoshop" },
  ai: { category: "design", color: "text-orange-600", icon: "adobe-illustrator" },
  eps: { category: "design", color: "text-purple-600", icon: "image" },
  indd: { category: "design", color: "text-pink-600" },
  aep: { category: "design", color: "text-violet-600" },
  xd: { category: "design", color: "text-fuchsia-600" },
  exe: { category: "executable", color: NEUTRAL, icon: "exe" },
  msi: { category: "executable", color: NEUTRAL, icon: "exe" },
  dmg: { category: "executable", color: NEUTRAL, icon: "disc" },
  apk: { category: "executable", color: "text-green-600", icon: "android" },
  deb: { category: "executable", color: "text-rose-600", icon: "zip" },
  iso: { category: "executable", color: NEUTRAL, icon: "disc" },
  app: { category: "executable", color: NEUTRAL, icon: "folder-app" },
  pkg: { category: "executable", color: NEUTRAL },
  ipa: { category: "executable", color: NEUTRAL, icon: "applescript" },
  aab: { category: "executable", color: "text-green-600" },
  rpm: { category: "executable", color: "text-red-600", icon: "zip" },
  ttf: { category: "font", color: NEUTRAL, icon: "font" },
  otf: { category: "font", color: NEUTRAL, icon: "font" },
  woff: { category: "font", color: NEUTRAL, icon: "font" },
  woff2: { category: "font", color: NEUTRAL, icon: "font" },
} satisfies Record<string, FileTypeExtension>

const FILE_TYPE_CATEGORIES = [
  "archive",
  "audio",
  "code",
  "design",
  "document",
  "empty",
  "executable",
  "folder",
  "font",
  "image",
  "presentation",
  "spreadsheet",
  "video",
] as const satisfies readonly FileTypeCategory[]

type FileTypeExtensionName = keyof typeof FILE_TYPE_EXTENSIONS

type FileTypeName =
  | FileTypeExtensionName
  | (typeof FILE_TYPE_CATEGORIES)[number]

const FILE_TYPE_EXTENSION_NAMES = Object.keys(
  FILE_TYPE_EXTENSIONS
) as FileTypeExtensionName[]


type ResolvedFileType = {
  type: string
  category: FileTypeCategory
  label?: string
  color: string
  icon?: FileTypeIcon
}

const extensions: Record<string, FileTypeExtension> = FILE_TYPE_EXTENSIONS

function has(record: object, key: string) {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function isCategory(value: string): value is FileTypeCategory {
  return (FILE_TYPE_CATEGORIES as readonly string[]).includes(value)
}

function resolveFileType(type?: string): ResolvedFileType {
  const key = (type ?? "").trim().toLowerCase().replace(/^\.+/, "")

  if (!key || key === "empty") {
    return { type: "empty", category: "empty", color: CATEGORY_COLORS.empty }
  }

  const extension = has(extensions, key) ? extensions[key] : null
  if (extension) {
    return {
      type: key,
      category: extension.category,
      label: extension.label ?? key.toUpperCase(),
      color: extension.color,
      icon: extension.icon,
    }
  }

  if (isCategory(key)) {
    return { type: key, category: key, color: CATEGORY_COLORS[key] }
  }

  return {
    type: key,
    category: "file",
    label: key.toUpperCase(),
    color: CATEGORY_COLORS.file,
  }
}

const MIME_TYPES: Record<string, FileTypeName> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/rtf": "rtf",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.ms-excel.sheet.macroenabled.12": "xlsm",
  "application/vnd.apple.keynote": "key",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/vnd.rar": "rar",
  "application/x-rar-compressed": "rar",
  "application/x-7z-compressed": "7z",
  "application/x-tar": "tar",
  "application/gzip": "gz",
  "application/x-gzip": "gz",
  "application/x-bzip2": "bz2",
  "application/json": "json",
  "application/xml": "xml",
  "application/yaml": "yaml",
  "application/x-yaml": "yaml",
  "application/rss+xml": "rss",
  "application/javascript": "js",
  "application/x-httpd-php": "php",
  "application/x-sh": "sh",
  "application/x-msdownload": "exe",
  "application/x-msi": "msi",
  "application/vnd.android.package-archive": "apk",
  "application/vnd.debian.binary-package": "deb",
  "application/x-apple-diskimage": "dmg",
  "application/x-iso9660-image": "iso",
  "application/x-font-ttf": "ttf",
  "application/font-woff": "woff",
  "application/postscript": "eps",
  "application/vnd.adobe.photoshop": "psd",
  "image/vnd.adobe.photoshop": "psd",
  "image/jpeg": "jpg",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "video/quicktime": "mov",
  "video/x-msvideo": "avi",
  "video/x-matroska": "mkv",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/x-flac": "flac",
  "audio/x-aiff": "aiff",
  "video/x-ms-wmv": "wmv",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/x-markdown": "md",
  "text/x-python": "py",
  "text/x-c": "c",
  "text/yaml": "yaml",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "text/html": "html",
  "text/css": "css",
  "text/javascript": "js",
  "text/xml": "xml",
  "application/node": "cjs",
  "application/java-archive": "jar",
  "application/x-ipynb+json": "ipynb",
  "application/x-ndjson": "ndjson",
  "application/vnd.sqlite3": "sqlite",
  "application/x-sqlite3": "sqlite",
  "application/vnd.apple.mpegurl": "m3u8",
  "application/x-mpegurl": "m3u8",
  "application/x-subrip": "srt",
  "message/rfc822": "eml",
  "application/x-rpm": "rpm",
  "application/x-pem-file": "pem",
  "application/x-x509-ca-cert": "crt",
  "application/pkix-cert": "crt",
  "application/zstd": "zst",
  "application/x-xz": "xz",
  "text/x-c++src": "cpp",
  "text/x-c++hdr": "hpp",
  "text/x-kotlin": "kt",
  "text/x-swift": "swift",
  "text/x-rsrc": "r",
  "text/x-lua": "lua",
  "text/x-scala": "scala",
  "text/x-diff": "diff",
  "text/x-patch": "patch",
  "text/x-makefile": "makefile",
}

const FILE_NAMES: Record<string, FileTypeName> = {
  containerfile: "dockerfile",
  gnumakefile: "makefile",
  ".dev.vars": "env",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".gitkeep": "git",
  ".gitconfig": "git",
  ".git-blame-ignore-revs": "git",
  ".mailmap": "git",
  "bun.lockb": "lock",
  "go.sum": "lock",
  "go.mod": "go",
  "go.work": "go",
  gemfile: "rb",
  rakefile: "rb",
  brewfile: "rb",
  podfile: "rb",
  vagrantfile: "rb",
  fastfile: "rb",
  ".bashrc": "bash",
  ".bash_profile": "bash",
  ".bash_aliases": "bash",
  ".bash_logout": "bash",
  ".zshrc": "zsh",
  ".zprofile": "zsh",
  ".zshenv": "zsh",
  ".zlogin": "zsh",
  ".envrc": "sh",
  ".profile": "sh",
  ".editorconfig": "ini",
  ".npmrc": "ini",
  ".pypirc": "ini",
  ".flake8": "ini",
  ".pylintrc": "ini",
  ".coveragerc": "ini",
  caddyfile: "conf",
  ".htaccess": "conf",
  ".babelrc": "json",
  ".swcrc": "json",
  ".cursorrules": "md",
  readme: "txt",
  license: "txt",
  licence: "txt",
  changelog: "txt",
  codeowners: "txt",
  ".nvmrc": "txt",
  ".node-version": "txt",
  ".python-version": "txt",
  ".ruby-version": "txt",
  ".tool-versions": "txt",
  ".terraform-version": "txt",
}

const EXTENSION_ALIASES: Record<string, FileTypeName> = {
  cer: "crt",
  mak: "makefile",
  mk: "makefile",
  sqlite3: "sqlite",
}

const NAME_PATTERNS: [RegExp, FileTypeName][] = [
  [/^\.env\./, "env"],
  [/^(docker|container)file\./, "dockerfile"],
  [/^\.[\w-]+ignore$/, "ignore"],
]

const MIME_FAMILIES: Record<string, FileTypeName> = {
  image: "image",
  video: "video",
  audio: "audio",
  font: "font",
  text: "txt",
}

const MIME_PATTERN =
  /^(application|audio|font|image|message|model|multipart|text|video)\/[\w.+-]+$/
const URL_ORIGIN = /^[a-z][\w+.-]*:\/\/[^/]*/
const NAME_END = /(\.\d*[a-z][a-z\d]*|[\\/])$/

function getFileType(value: string): FileTypeName | (string & {}) {
  let input = value.trim().toLowerCase()

  if (URL_ORIGIN.test(input)) {
    input = input.split(/[?#]/)[0]!.replace(URL_ORIGIN, "")
    if (input === "/") return "empty"
  } else if (!NAME_END.test(input)) {
    input = input.split(/[?#]/)[0]!
  }
  if (!input) return "empty"
  if (input.endsWith("/") || input.endsWith("\\")) return "folder"

  const mime = input.split(";")[0]!.trim()
  if (MIME_PATTERN.test(mime)) {
    if (has(MIME_TYPES, mime)) return MIME_TYPES[mime]!
    const [family = "", subtype = ""] = mime.split("/")
    const tail = subtype.slice(subtype.lastIndexOf(".") + 1)
    if (subtype.includes(".") && has(extensions, tail)) return tail
    if (
      has(extensions, subtype) &&
      (family === "application" ||
        family === "text" ||
        extensions[subtype]!.category === family)
    ) {
      return subtype
    }
    return has(MIME_FAMILIES, family) ? MIME_FAMILIES[family]! : "empty"
  }

  const name = input.split(/[\\/]/).pop() ?? ""
  if (has(FILE_NAMES, name)) return FILE_NAMES[name]!
  const dot = name.lastIndexOf(".")
  const extension = name.slice(dot + 1)
  if (has(EXTENSION_ALIASES, extension)) return EXTENSION_ALIASES[extension]!
  if (!has(extensions, extension)) {
    const match = NAME_PATTERNS.find(([pattern]) => pattern.test(name))
    if (match) return match[1]
  }
  if (dot <= 0) {
    return resolveFileType(extension).category === "file" ? "empty" : extension
  }

  return extension || "empty"
}

function getFileTypeCategory(type?: string): FileTypeCategory {
  return resolveFileType(type).category
}


const STROKE = { vectorEffect: "non-scaling-stroke" } as const

const GLYPHS: Partial<Record<FileTypeCategory, ReactNode>> = {
  document: <path {...STROKE} d="M8 12h8M8 15h5.5M8 18h7" />,
  spreadsheet: (
    <>
      <rect {...STROKE} x="7.5" y="11" width="9" height="8" rx="1" />
      <path {...STROKE} d="M7.5 14.5h9M11 11v8" />
    </>
  ),
  presentation: (
    <>
      <rect {...STROKE} x="7" y="11" width="10" height="5.5" rx="1" />
      <path {...STROKE} d="m9.5 19.5 2.5-3 2.5 3" />
    </>
  ),
  image: (
    <>
      <path {...STROKE} d="m7 19.5 3.5-5.5 2.75 3.75 1.25-1.75 2.5 3.5Z" />
      <circle {...STROKE} cx="14.25" cy="12" r="1.25" />
    </>
  ),
  video: <path {...STROKE} d="M9.5 11v8l7-4Z" />,
  audio: (
    <>
      <path {...STROKE} d="M12.5 18v-7l3 1.5" />
      <circle {...STROKE} cx="10.75" cy="18" r="1.75" />
    </>
  ),
  code: <path {...STROKE} d="m10 12-3 3 3 3m4-6 3 3-3 3" />,
  archive: (
    <>
      <rect {...STROKE} x="7" y="11" width="10" height="3" rx="0.75" />
      <path
        {...STROKE}
        d="M8 14v4.5a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V14M11 16.5h2"
      />
    </>
  ),
  design: (
    <>
      <circle {...STROKE} cx="10.5" cy="13" r="2.5" />
      <rect {...STROKE} x="12" y="14.5" width="5" height="5" rx="1" />
    </>
  ),
  executable: (
    <>
      <rect {...STROKE} x="7.5" y="10.75" width="3.5" height="3.5" rx="0.75" />
      <rect {...STROKE} x="13" y="10.75" width="3.5" height="3.5" rx="0.75" />
      <rect {...STROKE} x="7.5" y="16.25" width="3.5" height="3.5" rx="0.75" />
      <rect {...STROKE} x="13" y="16.25" width="3.5" height="3.5" rx="0.75" />
    </>
  ),
  font: <path {...STROKE} d="M8.5 12.5V11h7v1.5M12 11v8m-1.5 0h3" />,
  folder: (
    <path
      {...STROKE}
      d="M7 12a1 1 0 0 1 1-1h2.25a1 1 0 0 1 .8.4l.9 1.1H16a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1Z"
    />
  ),
}


const PAGE_PATH =
  "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7.586a2 2 0 0 1 1.414.586l4.414 4.414A2 2 0 0 1 20 8.414V20a2 2 0 0 1-2 2Z"
const FOLD_PATH = "M14 2v5a1 1 0 0 0 1 1h5"
const FLAP_PATH =
  "M13.586 2a2 2 0 0 1 1.414.586l4.414 4.414A2 2 0 0 1 20 8.414V8h-5a1 1 0 0 1-1-1V2Z"

const PAGE_PATH_SQUARE = "M4 22V2h10l6 6v14Z"
const FOLD_PATH_SQUARE = "M14 2v6h6"
const FLAP_PATH_SQUARE = "M14 2l6 6h-6Z"
const ROUND = "[display:var(--file-type-round,inline)]"
const SQUARE = "[display:var(--file-type-square,none)]"

const fileTypeVariants = cva(
  [
    "@container relative inline-block shrink-0 align-middle leading-none select-none",
    "size-(--file-type-size)",
    "[--file-type-foreground:white]",
  ],
  {
    variants: {
      size: {
        mini: "[--file-type-size:--spacing(4.5)]",
        xs: "[--file-type-size:--spacing(6)]",
        sm: "[--file-type-size:--spacing(8)]",
        default: "[--file-type-size:--spacing(10)]",
        lg: "[--file-type-size:--spacing(12)]",
        xl: "[--file-type-size:--spacing(14)]",
      },
    },
    defaultVariants: {
      size: "default",
    },
  }
)

type FileTypeVariant = "icon" | "outline" | "solid" | "light" | "mono"
type PageVariant = Exclude<FileTypeVariant, "icon">

const MONO = "text-muted-foreground [--file-type-foreground:var(--background)]"

const PAGE_CLASS: Record<PageVariant, string> = {
  outline: "fill-transparent stroke-(color:--file-type-outline)",
  light: "fill-muted stroke-(color:--file-type-outline)",
  solid:
    "fill-[var(--file-type-fill,currentColor)] stroke-[var(--file-type-fill,currentColor)]",
  mono: "fill-transparent stroke-(color:--file-type-outline)",
}

const FOLD_CLASS: Record<PageVariant, string> = {
  outline: "stroke-(color:--file-type-outline)",
  light: "stroke-(color:--file-type-outline)",
  solid: "stroke-white/45",
  mono: "stroke-(color:--file-type-outline)",
}

const GLYPH_CLASS: Record<PageVariant, string> = {
  outline: "dark:text-[color-mix(in_oklab,currentColor_70%,white)]",
  light: "dark:text-[color-mix(in_oklab,currentColor_70%,white)]",
  solid: "text-[color:var(--file-type-glyph,var(--file-type-foreground))]",
  mono: "",
}

const LABEL_TEXT_CLASS: Record<PageVariant, string> = {
  outline: "text-(color:--file-type-foreground)",
  light: "text-(color:--file-type-foreground)",
  solid:
    "max-w-[calc(200cqw/3)] text-[color:var(--file-type-glyph,var(--file-type-foreground))]",
  mono: "text-(color:--file-type-foreground)",
}

const LABEL_CLASS: Record<PageVariant, string> = {
  outline: "bg-current",
  light: "bg-current",
  solid:
    "left-1/6 w-2/3 px-[3cqw] text-[length:min(20.5cqw,calc(65.6cqw/(var(--file-type-chars)*0.8)))] @max-[21px]:px-0 @max-[21px]:text-[length:min(32.5cqw,5.8px,calc(66cqw/(var(--file-type-chars)*0.9)))]",
  mono: "bg-current",
}


type FileTypeProps = Omit<ComponentProps<"span">, "children"> & {
  type?: FileTypeName | (string & {})
  variant?: FileTypeVariant
  open?: boolean
  size?: VariantProps<typeof fileTypeVariants>["size"]
  label?: ReactNode
  glyph?: boolean
  icon?: ReactNode
  labelClassName?: string
}

function FileType({
  type,
  variant = "icon",
  open = false,
  size = "default",
  label,
  glyph,
  icon,
  labelClassName,
  className,
  ...props
}: FileTypeProps) {
  const resolved = resolveFileType(type)
  const text = label !== undefined ? label : resolved.label
  const hasText = text !== undefined && text !== null && text !== ""
  const spelled = resolved.label ? resolved.type.toUpperCase() : undefined
  const typeName = spelled
    ? `${spelled} file`
    : CATEGORY_NAMES[resolved.category]
  const custom = typeof label === "string" ? label.toUpperCase() : ""
  const name =
    custom && custom !== resolved.label && custom !== spelled
      ? `${label}, ${typeName}`
      : typeName

  if (variant === "icon") {
    const setIcon =
      resolved.category === "folder" && open
        ? "folder-open"
        : (resolved.icon ?? CATEGORY_ICONS[resolved.category])
    const { dark, light } = fileTypeIconSources(setIcon)
    return (
      <span
        role="img"
        aria-label={name}
        data-slot="file-type"
        data-type={resolved.type}
        data-category={resolved.category}
        data-variant={variant}
        data-size={size}
        className={cn(fileTypeVariants({ size }), className)}
        {...props}
      >
        {
}
        <img
          data-slot="file-type-icon"
          src={light ?? dark}
          alt=""
          draggable={false}
          className={cn("size-full", light && "dark:hidden")}
        />
        {light ? (
          <img
            data-slot="file-type-icon"
            src={dark}
            alt=""
            draggable={false}
            className="hidden size-full dark:block"
          />
        ) : null}
      </span>
    )
  }

  const hasIcon = icon !== undefined && icon !== null && icon !== false
  const showLabel = hasText && !glyph && !hasIcon
  const glyphNode = showLabel || hasIcon ? null : GLYPHS[resolved.category]

  return (
    <span
      role="img"
      aria-label={name}
      data-slot="file-type"
      data-type={resolved.type}
      data-category={resolved.category}
      data-variant={variant}
      data-size={size}
      className={cn(
        fileTypeVariants({ size }),
        variant === "mono" ? MONO : resolved.color,
        className
      )}
      {...props}
    >
      <svg
        data-slot="file-type-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={cn(
          "absolute inset-0 size-full overflow-visible [stroke-width:var(--file-type-stroke,max(1px,2.5cqw))] [--file-type-outline:var(--file-type-border,color-mix(in_oklab,var(--muted-foreground)_40%,transparent))] @max-[21px]:[--file-type-outline:var(--file-type-border,color-mix(in_oklab,var(--muted-foreground)_65%,transparent))]",
          "[--file-type-round:inline]",
          "[--file-type-square:none]"
        )}
      >
        <path
          {...STROKE}
          d={PAGE_PATH}
          className={cn(PAGE_CLASS[variant], ROUND)}
        />
        <path
          {...STROKE}
          d={PAGE_PATH_SQUARE}
          strokeLinejoin="miter"
          className={cn(PAGE_CLASS[variant], SQUARE)}
        />
        {variant === "solid" ? (
          <>
            <path
              d={FLAP_PATH}
              className={cn("fill-white/30 stroke-none", ROUND)}
            />
            <path
              d={FLAP_PATH_SQUARE}
              className={cn("fill-white/30 stroke-none", SQUARE)}
            />
          </>
        ) : null}
        <path
          {...STROKE}
          d={FOLD_PATH}
          className={cn(FOLD_CLASS[variant], ROUND)}
        />
        <path
          {...STROKE}
          d={FOLD_PATH_SQUARE}
          strokeLinejoin="miter"
          className={cn(FOLD_CLASS[variant], SQUARE)}
        />
        {glyphNode ? (
          <g
            data-slot="file-type-glyph"
            stroke="currentColor"
            className={cn(
              "origin-[12px_15px] scale-75 @max-[21px]:scale-100",
              GLYPH_CLASS[variant]
            )}
          >
            {glyphNode}
          </g>
        ) : null}
      </svg>
      {hasIcon ? (
        <span
          data-slot="file-type-custom-icon"
          aria-hidden="true"
          className={cn(
            "absolute top-[62.5%] left-1/2 flex size-[37.5cqw] -translate-1/2 items-center justify-center @max-[21px]:size-[50cqw] [&>svg]:size-full",
            GLYPH_CLASS[variant]
          )}
        >
          {icon}
        </span>
      ) : null}
      {showLabel ? (
        <span
          data-slot="file-type-label"
          style={
            {
              "--file-type-chars": typeof text === "string" ? text.length : 4,
            } as CSSProperties
          }
          className={cn(
            "absolute top-(--file-type-label-y) left-[5%] flex h-(--file-type-label-h) max-w-[95%] items-center justify-center overflow-hidden rounded-[var(--file-type-radius,var(--file-type-label-radius,10cqw))] px-[var(--file-type-label-px,7cqw)] font-medium whitespace-nowrap",
            "text-[length:min(24cqw,calc((95cqw-2*var(--file-type-label-px,7cqw))/(var(--file-type-chars)*0.72)))] [--file-type-label-h:35%] [--file-type-label-y:45%]",
            "supports-[margin:round(1cap,1px)]:mt-[calc(round(nearest,calc(var(--file-type-label-y)+(var(--file-type-label-h)+1cap)/2),1px)-var(--file-type-label-y)-(var(--file-type-label-h)+1cap)/2)]",
            "@max-[21px]:px-[4cqw] @max-[21px]:text-[length:min(32.5cqw,5.8px,calc(87cqw/(var(--file-type-chars)*0.88)))] @max-[21px]:font-semibold @max-[21px]:[--file-type-label-h:45%] @max-[21px]:[--file-type-label-y:40%]",
            "[--file-type-label-radius:10cqw]",
            "[--file-type-label-px:7cqw]",
            LABEL_CLASS[variant],
            labelClassName
          )}
        >
          <span
            className={cn(
              "max-w-[min(95cqw,calc(100%+2*max(0px,var(--file-type-label-px,7cqw)-7cqw)))] shrink-0 truncate py-[0.25em] [text-box:trim-both_cap_alphabetic] @max-[21px]:max-w-full",
              LABEL_TEXT_CLASS[variant]
            )}
          >
            {text}
          </span>
        </span>
      ) : null}
    </span>
  )
}

export {
  FILE_TYPE_CATEGORIES,
  FILE_TYPE_EXTENSION_NAMES,
  FileType,
  fileTypeVariants,
  getFileType,
  getFileTypeCategory,
  type FileTypeCategory,
  type FileTypeName,
  type FileTypeProps,
  type FileTypeVariant,
}