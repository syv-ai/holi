// Holi: the icons FileType's default `icon` variant draws, from Material Icon
// Theme (MIT, github.com/material-extensions/vscode-material-icon-theme), the
// most installed VS Code file icon theme. Only the icons FileType's table names
// are imported, so the bundle carries these and not the set's 1,200; each is a
// few hundred bytes, which Vite inlines as a data URL.
import adobeIllustrator from "material-icon-theme/icons/adobe-illustrator.svg?url"
import adobeIllustratorLight from "material-icon-theme/icons/adobe-illustrator_light.svg?url"
import adobePhotoshop from "material-icon-theme/icons/adobe-photoshop.svg?url"
import adobePhotoshopLight from "material-icon-theme/icons/adobe-photoshop_light.svg?url"
import android from "material-icon-theme/icons/android.svg?url"
import applescript from "material-icon-theme/icons/applescript.svg?url"
import astro from "material-icon-theme/icons/astro.svg?url"
import audio from "material-icon-theme/icons/audio.svg?url"
import c from "material-icon-theme/icons/c.svg?url"
import certificate from "material-icon-theme/icons/certificate.svg?url"
import console from "material-icon-theme/icons/console.svg?url"
import cpp from "material-icon-theme/icons/cpp.svg?url"
import csharp from "material-icon-theme/icons/csharp.svg?url"
import css from "material-icon-theme/icons/css.svg?url"
import cuda from "material-icon-theme/icons/cuda.svg?url"
import dart from "material-icon-theme/icons/dart.svg?url"
import database from "material-icon-theme/icons/database.svg?url"
import diff from "material-icon-theme/icons/diff.svg?url"
import disc from "material-icon-theme/icons/disc.svg?url"
import docker from "material-icon-theme/icons/docker.svg?url"
import document from "material-icon-theme/icons/document.svg?url"
import elixir from "material-icon-theme/icons/elixir.svg?url"
import email from "material-icon-theme/icons/email.svg?url"
import exe from "material-icon-theme/icons/exe.svg?url"
import figma from "material-icon-theme/icons/figma.svg?url"
import file from "material-icon-theme/icons/file.svg?url"
import folder from "material-icon-theme/icons/folder.svg?url"
import folderApp from "material-icon-theme/icons/folder-app.svg?url"
import folderOpen from "material-icon-theme/icons/folder-open.svg?url"
import font from "material-icon-theme/icons/font.svg?url"
import git from "material-icon-theme/icons/git.svg?url"
import go from "material-icon-theme/icons/go.svg?url"
import gradle from "material-icon-theme/icons/gradle.svg?url"
import graphql from "material-icon-theme/icons/graphql.svg?url"
import h from "material-icon-theme/icons/h.svg?url"
import hcl from "material-icon-theme/icons/hcl.svg?url"
import hclLight from "material-icon-theme/icons/hcl_light.svg?url"
import hpp from "material-icon-theme/icons/hpp.svg?url"
import html from "material-icon-theme/icons/html.svg?url"
import image from "material-icon-theme/icons/image.svg?url"
import jar from "material-icon-theme/icons/jar.svg?url"
import java from "material-icon-theme/icons/java.svg?url"
import javascript from "material-icon-theme/icons/javascript.svg?url"
import json from "material-icon-theme/icons/json.svg?url"
import jupyter from "material-icon-theme/icons/jupyter.svg?url"
import key from "material-icon-theme/icons/key.svg?url"
import kotlin from "material-icon-theme/icons/kotlin.svg?url"
import lock from "material-icon-theme/icons/lock.svg?url"
import log from "material-icon-theme/icons/log.svg?url"
import lua from "material-icon-theme/icons/lua.svg?url"
import makefile from "material-icon-theme/icons/makefile.svg?url"
import markdown from "material-icon-theme/icons/markdown.svg?url"
import mdx from "material-icon-theme/icons/mdx.svg?url"
import onnx from "material-icon-theme/icons/onnx.svg?url"
import pdf from "material-icon-theme/icons/pdf.svg?url"
import php from "material-icon-theme/icons/php.svg?url"
import powerpoint from "material-icon-theme/icons/powerpoint.svg?url"
import powershell from "material-icon-theme/icons/powershell.svg?url"
import prisma from "material-icon-theme/icons/prisma.svg?url"
import proto from "material-icon-theme/icons/proto.svg?url"
import python from "material-icon-theme/icons/python.svg?url"
import pythonMisc from "material-icon-theme/icons/python-misc.svg?url"
import pytorch from "material-icon-theme/icons/pytorch.svg?url"
import r from "material-icon-theme/icons/r.svg?url"
import react from "material-icon-theme/icons/react.svg?url"
import reactTs from "material-icon-theme/icons/react_ts.svg?url"
import ruby from "material-icon-theme/icons/ruby.svg?url"
import rust from "material-icon-theme/icons/rust.svg?url"
import sass from "material-icon-theme/icons/sass.svg?url"
import scala from "material-icon-theme/icons/scala.svg?url"
import settings from "material-icon-theme/icons/settings.svg?url"
import sketch from "material-icon-theme/icons/sketch.svg?url"
import subtitles from "material-icon-theme/icons/subtitles.svg?url"
import svelte from "material-icon-theme/icons/svelte.svg?url"
import svg from "material-icon-theme/icons/svg.svg?url"
import swift from "material-icon-theme/icons/swift.svg?url"
import table from "material-icon-theme/icons/table.svg?url"
import terraform from "material-icon-theme/icons/terraform.svg?url"
import toml from "material-icon-theme/icons/toml.svg?url"
import tomlLight from "material-icon-theme/icons/toml_light.svg?url"
import tune from "material-icon-theme/icons/tune.svg?url"
import typescript from "material-icon-theme/icons/typescript.svg?url"
import video from "material-icon-theme/icons/video.svg?url"
import vue from "material-icon-theme/icons/vue.svg?url"
import webassembly from "material-icon-theme/icons/webassembly.svg?url"
import word from "material-icon-theme/icons/word.svg?url"
import xml from "material-icon-theme/icons/xml.svg?url"
import yaml from "material-icon-theme/icons/yaml.svg?url"
import zip from "material-icon-theme/icons/zip.svg?url"

/**
 * Every icon by its name in the set. A `<name>_light` entry is the set's own
 * redraw of `<name>` for a light theme, where the original fades.
 */
const FILE_TYPE_ICONS = {
  "adobe-illustrator": adobeIllustrator,
  "adobe-illustrator_light": adobeIllustratorLight,
  "adobe-photoshop": adobePhotoshop,
  "adobe-photoshop_light": adobePhotoshopLight,
  android,
  applescript,
  astro,
  audio,
  c,
  certificate,
  console,
  cpp,
  csharp,
  css,
  cuda,
  dart,
  database,
  diff,
  disc,
  docker,
  document,
  elixir,
  email,
  exe,
  figma,
  file,
  folder,
  "folder-app": folderApp,
  "folder-open": folderOpen,
  font,
  git,
  go,
  gradle,
  graphql,
  h,
  hcl,
  "hcl_light": hclLight,
  hpp,
  html,
  image,
  jar,
  java,
  javascript,
  json,
  jupyter,
  key,
  kotlin,
  lock,
  log,
  lua,
  makefile,
  markdown,
  mdx,
  onnx,
  pdf,
  php,
  powerpoint,
  powershell,
  prisma,
  proto,
  python,
  "python-misc": pythonMisc,
  pytorch,
  r,
  react,
  "react_ts": reactTs,
  ruby,
  rust,
  sass,
  scala,
  settings,
  sketch,
  subtitles,
  svelte,
  svg,
  swift,
  table,
  terraform,
  toml,
  "toml_light": tomlLight,
  tune,
  typescript,
  video,
  vue,
  webassembly,
  word,
  xml,
  yaml,
  zip,
}

type FileTypeIcon = Exclude<keyof typeof FILE_TYPE_ICONS, `${string}_light`>

/** An icon's source, and its light-theme redraw where the set has one. */
function fileTypeIconSources(icon: FileTypeIcon): {
  dark: string
  light: string | undefined
} {
  const icons: Record<string, string> = FILE_TYPE_ICONS
  return { dark: icons[icon]!, light: icons[`${icon}_light`] }
}

export { fileTypeIconSources, type FileTypeIcon }
