const webpack = require('@nativescript/webpack')
const SharedGraphPlugin = require('./scripts/shared-graph.cjs')
module.exports = (env) => {
  webpack.init(env)
  webpack.useConfig('vue')
  webpack.chainWebpack((config) => {
    config.plugin('SharedGraph').use(SharedGraphPlugin)
    config.module.rule('ts').use('ts-loader').loader(require.resolve('ts-loader'))
    config.resolve.alias.delete('module')
    config.resolve.set('fallback', {})
  })
  return webpack.resolveConfig()
}
