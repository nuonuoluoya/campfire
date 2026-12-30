'use strict'

const cloud = require('wx-server-sdk')
const handle = require('./service')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

exports.main = event => handle(cloud.database(), cloud.getWXContext(), event)
