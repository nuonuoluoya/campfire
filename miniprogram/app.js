const vault = require('./lib/vault')
App({
  onHide() { vault.flush() }
})
