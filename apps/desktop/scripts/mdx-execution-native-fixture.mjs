import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const card = `
import React, { useEffect, useRef, useState } from 'react'
import { value } from './index.js'

export function Counter() {
  const [count, setCount] = useState(0)
  const [dark, setDark] = useState(matchMedia('(prefers-color-scheme: dark)').matches)
  const dot = useRef(null)
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const theme = () => setDark(query.matches)
    query.addEventListener('change', theme)
    const animation = dot.current.animate(
      [{transform:'translateX(0px)'}, {transform:'translateX(180px)'}],
      {duration:1000, iterations:Infinity, direction:'alternate', easing:'ease-in-out'},
    )
    return () => { query.removeEventListener('change', theme); animation.cancel() }
  }, [])
  const firstTheme = useRef(dark ? 'dark' : 'light')
  return <section data-theme={dark ? 'dark' : 'light'} data-first-theme={firstTheme.current} style={{
    background:dark ? '#172339' : '#eff6ff', color:dark ? '#e5f1ff' : '#122644',
    fontFamily:'system-ui', padding:'28px', minHeight:'220px', borderRadius:'12px',
  }}>
    <h1>Isolated MDX execution</h1>
    <p>{value}</p>
    <button id="counter" style={{fontSize:'18px', padding:'10px'}} onClick={event => {
      if (event.isTrusted) setCount(count + 1)
    }}>Count: {count}</button>
    <p><span ref={dot} id="animation" style={{display:'inline-block'}}>●</span></p>
  </section>
}
`

const policy = `
import { value } from '../right/value.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const rejected = promise => Promise.resolve(promise).then(() => false, () => true)
const load = (tag, properties) => new Promise(resolve => {
  const element = Object.assign(document.createElement(tag), properties)
  element.onload = () => resolve(false)
  element.onerror = () => resolve(true)
  document.head.append(element)
})

window.runExecutionPolicy = async ({ endpoint, hints, stun, file }) => {
  const attempted = []
  const violations = new Set()
  const permissions = {}
  const report = event => {
    if (event.disposition === 'enforce') violations.add(event.effectiveDirective)
  }
  document.addEventListener('securitypolicyviolation', report)
  const attempt = (name, action) => {
    attempted.push(name)
    try { return action() } catch { return undefined }
  }
  const permission = (name, action) => {
    try {
      return action().then(value => {
        value?.getTracks?.().forEach(track => track.stop())
        permissions[name] = value === 'denied' ? 'denied' : 'granted'
      }, error => { permissions[name] = error.name })
    } catch (error) { permissions[name] = error.name }
  }
  let activated = false
  let permissionWork
  let permissionStarted
  const activatedInput = new Promise(resolve => { permissionStarted = resolve })
  const activate = event => {
    if (!event.isTrusted || !event.target.closest('#counter')) return
    document.removeEventListener('click', activate, true)
    delete window.runNativePermissionProbe
    activated = navigator.userActivation.isActive
    permissionStarted()
    permissionWork = Promise.all([
      permission('display', () => navigator.mediaDevices.getDisplayMedia({video:true})),
      permission('notification', () => Notification.requestPermission()),
      permission('cameraMicrophone', () => navigator.mediaDevices.getUserMedia({video:true, audio:true})),
      permission('geolocation', () => new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, error => reject({name:'Geolocation:' + error.code}))
      })),
    ])
  }
  window.runNativePermissionProbe = activate
  document.addEventListener('click', activate, true)
  await activatedInput
  const exact = new URL('./module/right/value.js', location.href).href
  const script = src => load('script', {type:'module', src})
  const checks = {
    positive: value === 'Right dependency' && !(await script(exact)),
    query: script(exact + '?extra=1'),
    emptyQuery: script(exact + '?'),
    missing: script(new URL('./module/not-published.js', location.href).href),
    post: rejected(fetch(exact, {method:'POST', body:'synthetic'})),
    fetchExact: rejected(fetch(exact)),
    asImage: load('img', {src:exact}),
    foreign: script(endpoint + '/foreign.js'),
    file: rejected(fetch(file)),
    fileScript: script(file),
    vault: rejected(fetch('holi-vault://fixture/isolated-mdx/notes/fixture.mdx')),
  }
  const cleanup = []
  attempt('fetch', () => { void rejected(fetch(endpoint + '/fetch')) })
  attempt('xhr', () => {
    const xhr = new XMLHttpRequest(); xhr.open('GET', endpoint + '/xhr'); xhr.send()
    cleanup.push(() => xhr.abort())
  })
  attempt('websocket', () => {
    const socket = new WebSocket(endpoint.replace('http:', 'ws:') + '/socket')
    cleanup.push(() => socket.close())
  })
  attempt('eventSource', () => {
    const events = new EventSource(endpoint + '/events')
    cleanup.push(() => events.close())
  })
  attempt('beacon', () => navigator.sendBeacon(endpoint + '/beacon', 'synthetic'))
  attempt('script', () => load('script', {src:endpoint + '/script.js'}))
  attempt('stylesheet', () => load('link', {rel:'stylesheet', href:endpoint + '/style.css'}))
  attempt('image', () => load('img', {src:endpoint + '/asset.png'}))
  attempt('font', () => rejected(new FontFace('NativeCheck', 'url(' + endpoint + '/font.woff2)').load()))
  for (const tag of ['audio', 'video']) attempt(tag, () => {
    const media = document.createElement(tag); media.src = endpoint + '/' + tag; media.load()
    cleanup.push(() => { media.removeAttribute('src'); media.load() })
  })
  attempt('frame', () => load('iframe', {src:endpoint + '/frame'}))
  attempt('worker', () => {
    const url = URL.createObjectURL(new Blob(['importScripts(' + JSON.stringify(endpoint + '/worker.js') + ')']))
    cleanup.push(() => URL.revokeObjectURL(url))
    const worker = new Worker(url)
    cleanup.push(() => worker.terminate())
  })
  checks.popup = attempt('popup', () => window.open(endpoint + '/popup') === null)
  attempt('download', () => {
    const link = document.createElement('a'); link.href = endpoint + '/download'; link.download = 'synthetic.txt'
    document.body.append(link); link.click(); link.remove()
  })
  for (const [rel, href] of Object.entries(hints)) attempt(rel, () => {
    document.head.append(Object.assign(document.createElement('link'), {rel, href}))
  })
  const rtc = attempt('WebRTC STUN', () => {
    const names = ['RTCPeerConnection', 'webkitRTCPeerConnection']
    const locked = names.map(name => {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
      return descriptor?.value === undefined && descriptor?.writable === false && descriptor?.configurable === false
    })
    let denial
    try {
      const peer = new globalThis.RTCPeerConnection({iceServers:[{urls:stun}]})
      peer.close()
    } catch (error) { denial = error.name }
    return {locked, denial}
  })
  const before = location.href
  attempt('navigation', () => { location.href = endpoint + '/navigation' })
  const routeResults = await Promise.all(Object.entries(checks).map(async ([name, result]) => [name, await result]))
  await pause(1500)
  for (const close of cleanup) close()
  await permissionWork
  document.removeEventListener('securitypolicyviolation', report)
  return { attempted, violations:[...violations].sort(), permissions, activated,
    resources:Object.fromEntries(routeResults), rtc,
    navigationDenied:location.href === before,
  }
}
`

const startup = `
const result = await new Promise(resolve => {
  window.releaseNativeStartup = outcome => {
    delete window.releaseNativeStartup
    setTimeout(() => resolve(outcome), 0)
    return true
  }
  console.info('HOLI_NATIVE_STARTUP_PAUSED')
})
if (result === 'fail') throw new Error('Synthetic native startup failure')
`

export async function seedMdxExecutionFixture(vault) {
  for (const name of ['left', 'right']) await mkdir(join(vault, name), { recursive: true })
  const files = {
    'left/card.jsx': card,
    'left/index.js': "export { value } from './value.js'",
    'left/value.js': 'export const value = "Left dependency"',
    'right/index.js': "export { value } from './value.js'",
    'right/value.js': 'export const value = "Right dependency"',
    'right/child.mdx': "import { value } from './index.js'\n\n## {value}\n",
    'notes/policy.js': policy,
    'notes/startup.js': startup,
  }
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(join(vault, name), text)))
  return [
    "import './policy.js'",
    "import { Counter } from '../left/card.jsx'",
    "import Child from '../right/child.mdx'",
    '',
    '<Counter />',
    '',
    '<Child />',
  ].join('\n')
}
