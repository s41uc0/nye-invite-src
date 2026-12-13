// Home Assistant starts the app with its options in /data/options.json. This turns them into the settings the server reads, then starts it.
const fs = require('fs');
let o = {};
try { o = JSON.parse(fs.readFileSync('/data/options.json', 'utf8')); } catch (e) { console.log('no /data/options.json, using defaults'); }
const set = (k, v) => { if (v !== undefined && v !== null && String(v).trim() !== '') process.env[k] = String(v).trim(); };
set('HOSTS', o.hosts); set('INVITERS', o.inviters); set('PRICE', o.price); set('PAYMENT_URL', o.payment_url); set('ALT_PAY_TEXT', o.alt_pay_text); set('CHAT_URL', o.chat_url);
set('ADMIN_KEY', o.admin_key); set('MOLLIE_API_KEY', o.mollie_api_key); set('PUBLIC_URL', o.public_url);
Object.assign(process.env, { HOST: '0.0.0.0', PORT: '8080', DATA_FILE: '/data/guests.json', INGRESS: '1' });   // /data is kept by Home Assistant and included in its backups
require('./server.js');
