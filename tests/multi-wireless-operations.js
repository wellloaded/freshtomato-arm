/*
 * Test the GUI using the files produced by router/www/Makefile.
 * Run: node tests/multi-wireless-operations.js /path/to/installed/www
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const www = process.argv[2];
if (!www) throw new Error('Pass the directory containing the packaged web pages.');

function read(file) {
	return fs.readFileSync(path.join(www, file), 'utf8')
		.replace(/<% anonupdate\(\); %>/g, '').replace(/<%[\s\S]*?%>/g, '0');
}

function section(source, start, end) {
	const from = source.indexOf(start);
	const to = source.indexOf(end, from + start.length);
	assert.ok(from >= 0 && to > from, start);
	return source.slice(from, to);
}

const basic = read('basic-network.asp');
const virtual = read('advanced-wlanvifs.asp');
const vlan = read('advanced-vlan.asp');
for (const page of [basic, virtual, vlan]) {
	for (const [, script] of page.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi))
		new vm.Script(script);
}

const wireless = read('wireless.js');
const helpers = read('wireless.jsx');
const topology = wireless.slice(wireless.indexOf('function wirelessClientConflict'));
const basicVerify = section(basic, 'function updateWanProtoOptions()', 'function pre_submit(');
const vifVerify = section(virtual, 'function verifyFields(focused, quiet)', 'function save()');
const vlanSave = section(vlan, 'function save()', 'function earlyInit()');
const wanPrefix = i => i ? 'wan'+(i+1) : 'wan';
const lanPrefix = i => i ? 'lan'+i : 'lan';
const radioModes = ['ap', 'apwds', 'sta', 'wet', 'wds', 'psta'];
const supportsPsta = /\['psta','Media Bridge'\]/.test(basic);

function formPage(code, maximum) {
	const fields = new Map();
	const messages = [];
	function E(id) {
		if (typeof id !== 'string') return id;
		if (!fields.has(id)) {
			const field = {id, value: '', checked: false, disabled: false, style: {}, row: {style: {}}};
			if (/^_f_wl\d+_mode$/.test(id))
				field.options = radioModes.map(value => ({value}));
			else if (/^_wan\d*_proto$/.test(id))
				field.options = ['dhcp', 'static', 'disabled'].map(value => ({value}));
			else if (/^_wan\d*_sta$/.test(id))
				field.options = ['wl0', 'wl1', 'wl2', ''].map(value => ({value}));
			else
				field.options = Array.from({length: 8}, () => ({}));
			fields.set(id, field);
		}
		return fields.get(id);
	}
	const ctx = vm.createContext({
		MAXWAN_NUM: maximum, MAX_BRIDGE_ID: 3, E, PR: id => E(id).row,
		elem: {display: () => {}}, alert: text => messages.push(text),
		ferror: {
			clear: f => { E(f).error = ''; },
			set: (f, text, quiet) => { E(f).error = text; if (!quiet) messages.push(text); },
			show: f => messages.push(E(f).error)
		},
		nphy: 0, acphy: 0, isMAC0: () => false, selectedBand: () => '0',
		refreshNetModes: () => {}, refreshChannels: () => {}, refreshBandWidth: () => {}
	});
	for (const name of ['v_ip','v_domain','v_length','v_range','v_wep','v_mac','v_macz','v_dns','v_netmask'])
		ctx[name] = () => true; // Leave unrelated address and credential validation to tomato.js.
	vm.runInContext(helpers+topology+code, ctx);

	function reset(settings) {
		fields.clear();
		messages.length = 0;
		ctx.wl_mode_last = undefined;
		ctx.nvram = {wan_proto: 'disabled', mwan_num: String(settings.logical), wlc_ifname: ''};
		ctx.wl_ifaces = settings.radios.map(({mode}, i) => ['eth'+(i+1), String(i), i, -1, 'test', '', 1, 4, mode]);
		ctx.bands = settings.radios.map(() => ['0']);
		const rows = [[0, 0, '192.168.1.1'], [1, 0, '0.0.0.0'], [2, 0, '0.0.0.0'], [3, 0, '0.0.0.0']];
		for (const [i,,addr] of rows) {
			const prefix = lanPrefix(i);
			ctx.nvram[prefix+'_ifname'] = 'br'+i;
			ctx.nvram[prefix+'_ipaddr'] = addr;
			ctx.nvram[prefix+'_ifnames'] = '';
		}
		ctx.lg = {getAllData: () => rows};
		ctx.bridgeNone = 4;
		ctx.vifs_possible = settings.radios.map((_, i) => [String(i)]);
		ctx.vifs_defined = settings.radios.map(({bridge}, i) => [String(i), 'eth'+(i+1), i, -1, 1, '', 1, '', '', '', '', bridge]);
		ctx.definedVIFidx = unit => ctx.vifs_defined.findIndex(x => x[0] == unit);
		settings.radios.forEach(({mode, bridge, on = true, vif}, i) => {
			E('_f_wl'+i+'_mode').value = mode;
			E('_f_wl'+i+'_radio').checked = on;
			E('_wl'+i+'_channel').value = '6';
			E('_wl'+i+'_net_mode').value = 'mixed';
			E('_wl'+i+'_security_mode').value = 'disabled';
			E('_f_wl'+i+'_macmode').value = 'disabled';
			if (bridge < 4) ctx.nvram[lanPrefix(bridge)+'_ifnames'] += ' eth'+(i+1);
			if (vif) {
				ctx.wl_ifaces.push(['wl'+i+'.1',i+'.1',i,1,'virtual','',1,4,'ap']);
				ctx.vifs_possible.push([i+'.1']);
				ctx.vifs_defined.push([i+'.1','wl'+i+'.1',i,1,1,'',1,'ap','','','',0]);
				ctx.nvram['wl'+i+'.1_bss_enabled'] = '1';
				E('_f_wl'+i+'.1_mode').value = 'ap';
				E('_f_wl'+i+'.1_radio').checked = true;
				E('_wl'+i+'.1_security_mode').value = 'disabled';
				E('_f_wl'+i+'.1_macmode').value = 'disabled';
			}
		});
		E('_mwan_num').selectedIndex = settings.logical - 1;
		E('_mwan_num').value = String(settings.logical);
		for (let i = 0; i < maximum; ++i) {
			const prefix = wanPrefix(i);
			const src = settings.wans[i] ?? 'off';
			E('_'+prefix+'_proto').value = ctx.nvram[prefix+'_proto'] = src === 'off' ? 'disabled' : 'dhcp';
			E('_'+prefix+'_sta').value = ctx.nvram[prefix+'_sta'] = typeof src === 'number' ? 'wl'+src : '';
			ctx.nvram[prefix+'_ifnameX'] = src === 'wire' ? 'vlan'+(i+2) : '';
		}
		return {errors: () => [...fields.values()].filter(f => f.error).map(f => f.id+': '+f.error)};
	}
	return {ctx, E, reset, messages};
}

const isBridge = r => r.mode === 'wet' || r.mode === 'psta';
function expected(settings, virtualPage) {
	const wans = settings.wans.slice(0, settings.logical);
	const selected = wans.filter(w => typeof w === 'number');
	const routed = wans.some(w => w !== 'off');
	if (wans.length > 1 && wans[0] === 'off' && wans[1] !== 'off') return false;
	if (new Set(selected).size !== selected.length || wans.includes('missing')) return false;
	if (selected.some((i, n) => settings.radios[i].on === false || (n > 0 && settings.radios[i].bridge === 4)))
		return false;
	const bridges = [];
	for (const [i, radio] of settings.radios.entries()) {
		if (virtualPage && selected.includes(i) !== (radio.on !== false && radio.mode === 'sta')) return false;
		if (selected.includes(i) || radio.on === false || !isBridge(radio)) continue;
		if (radio.bridge === 4 || (routed && radio.bridge === 0) ||
		    (radio.mode === 'psta' && radio.vif)) return false;
		bridges.push(radio.bridge);
	}
	return new Set(bridges).size === bridges.length;
}

const network = formPage(basicVerify, 2);
const vifs = formPage(vifVerify, 2);
const modeOptions = ['off','ap','apwds','wds','wet'];
if (supportsPsta) modeOptions.push('psta');
let cases = 0;
for (const count of [2,3]) {
	const sources = ['off','wire',...Array.from({length: count}, (_, i) => i)];
	for (let set = 0; set < modeOptions.length**count; ++set) {
		const radios = Array.from({length: count}, (_, i) => {
			const mode = modeOptions[Math.floor(set / modeOptions.length**i) % modeOptions.length];
			return {mode: mode === 'off' ? 'ap' : mode, on: mode !== 'off', bridge: i+1};
		});
		for (const first of sources) {
			for (const second of sources) {
				const settings = {radios, wans: [first,second], logical: second === 'off' ? 1 : 2};
				let result = network.reset(settings);
				assert.equal(Boolean(network.ctx.verifyFields(null, 1)), expected(settings, false),
					JSON.stringify(settings)+' '+result.errors().join(', '));
				for (let i = 0; i < count; i++) {
					if (radios[i].on && first !== 'off' && (first === i || second === i))
						assert.equal(network.E('_f_wl'+i+'_mode').value, 'sta');
				}
				++cases;
				if (first !== 'off' || second === 'off') {
					const configured = {
						...settings, radios: radios.map((r,i) => [first,second].includes(i) && r.on ? {...r,mode:'sta'} : r)
					};
					result = vifs.reset(configured);
					assert.equal(Boolean(vifs.ctx.verifyFields(null, 1)), expected(configured, true),
						JSON.stringify(configured)+' '+result.errors().join(', '));
					++cases;
				}
			}
		}
	}
}
console.log(cases+' Basic Network and Virtual Wireless topology cases passed');

let cfg = {radios:[{mode:'wet',bridge:1},{mode:'wet',bridge:2}], wans:['wire',1], logical:1};
network.reset(cfg);
assert.ok(network.ctx.verifyFields(null, 1));
assert.equal(network.E('_f_wl1_mode').value,'wet');
network.E('_mwan_num').value = '2';
network.E('_mwan_num').selectedIndex = 1;
assert.ok(network.ctx.verifyFields(null, 1));
assert.equal(network.E('_f_wl1_mode').value,'sta');
assert.equal(network.E('_f_wl0_mode').value,'wet');
network.E('_mwan_num').value = '1';
network.E('_mwan_num').selectedIndex = 0;
assert.ok(network.ctx.verifyFields(null, 1));
assert.equal(network.E('_f_wl1_mode').value,'wet');
assert.equal(network.E('_wan2_sta').error,'');
for (const [radios,wans,valid] of [
	[[{mode:'wet',bridge:0},{mode:'ap',bridge:1}], ['wire'], false],
	[[{mode:'wet',bridge:1},{mode:'wet',bridge:1}], ['off'], false],
	[[{mode:'wet',bridge:4},{mode:'ap',bridge:1}], ['off'], false],
	[[{mode:'psta',bridge:0},{mode:'ap',bridge:1}], ['off'], true],
	[[{mode:'psta',bridge:1,vif:true},{mode:'ap',bridge:2}], ['wire'], false],
	[[{mode:'wet',bridge:1},{mode:'ap',bridge:2}], ['missing'], false],
	[[{mode:'ap',bridge:0},{mode:'ap',bridge:4}], [0,1], false]
]) {
	if (!supportsPsta && radios.some(r => r.mode === 'psta')) continue;
	cfg = {radios,wans,logical:wans.length};
	const result = network.reset(cfg);
	assert.equal(Boolean(network.ctx.verifyFields(null, 1)), valid, result.errors().join(', '));
}
cfg = {radios:[{mode:'sta',bridge:1},{mode:'sta',bridge:2}],wans:[0],logical:1};
vifs.reset(cfg);
assert.equal(vifs.ctx.verifyFields(vifs.E('_f_wl1_mode'),1),0);
assert.match(vifs.messages.join(' '),/Increase the number of logical WANs/);
console.log('WAN count transitions, bridge safety and the Virtual Wireless capacity popup passed');

const radioSave = section(basic, "E('_wl'+u+'_radio').value = wradio", "E('_wl'+u+'_auth').value");
const saveRadio = vm.runInNewContext('(function(E,u,wradio){'+radioSave+'})');
for (const enabled of [false,true]) {
	saveRadio(network.E,0,enabled);
	assert.equal(network.E('_wl0_radio').value,enabled ? 1 : 0);
	assert.equal(network.E('_wl0_bss_enabled').value,network.E('_wl0_radio').value);
}

const stagedWAN = section(vlanSave,'var disabledWan = false;', 'for (i = 0; i < wl_ifaces.length; ++i)');
const stage = vm.runInNewContext('(function(nvram,fom,MAXWAN_NUM,wanPrefix,alert){var i,j;'+stagedWAN+'return true;})');
function stageVlan(sources, links) {
	const cfg = {mwan_num:String(sources.length)}, form = {mwan_num:{value:''}}, messages = [];
	sources.forEach((src,i) => {
		const p = wanPrefix(i);
		cfg[p+'_proto'] = src === 'off' ? 'disabled' : 'dhcp';
		cfg[p+'_sta'] = typeof src === 'number' ? 'wl'+src : '';
		for (const field of ['ifnameX','ifname','iface','hwaddr','proto'])
			form[p+'_'+field] = {value:field === 'ifnameX' ? links[i] : '',disabled:true};
	});
	return {saved:stage(cfg,form,sources.length,wanPrefix,msg => messages.push(msg)), form, messages};
}
assert.equal(stageVlan(['off'],['']).saved,true);
assert.equal(stageVlan(['wire'],['vlan2']).saved,true);
assert.equal(stageVlan(['wire','wire'],['vlan2','vlan3']).form.mwan_num.value,'2');
assert.equal(stageVlan([0,1],['','']).form.mwan_num.value,'2');
assert.match(stageVlan(['wire','wire'],['','vlan3']).messages[0],/consecutively/);
assert.equal(stageVlan(['wire','wire'],['vlan2','']).form.wan2_proto.value,'disabled');
console.log('6 Advanced VLAN WAN assignment cases passed');
