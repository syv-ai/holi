import { Http } from '@nativescript/core'
import { createGitHubHttp, type NativeRequest } from './github-http'

const request: NativeRequest = (options) => Http.request(options)

export const nativeGitHubHttp = createGitHubHttp(request)
