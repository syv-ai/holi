import { Http } from '@nativescript/core'
import { createGitHubHttp, type NativeRequest } from './github-http'

const nativeRequest: NativeRequest = (options) => Http.request(options)

export const githubHttp = createGitHubHttp(nativeRequest)
