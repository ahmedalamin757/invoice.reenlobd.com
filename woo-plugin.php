<?php
/**
 * Plugin Name: REENLO Connect
 * Description: Connects this WooCommerce store to the REENLO admin: instant order sync, REENLO order statuses, order protection (duplicate / block / fake-order shield / OTP) and incomplete-checkout capture.
 * Version: 1.0.4
 * Author: REENLO
 * Requires Plugins: woocommerce
 * WC requires at least: 6.0
 */
if (!defined('ABSPATH')) exit;
define('RNC_VER', '1.0.4');
define('RNC_SERVER', '{{SERVER}}');
define('RNC_SITE', '{{SITE}}');
define('RNC_SECRET', '{{SECRET}}');

add_action('before_woocommerce_init', function () {
	if (class_exists('\Automattic\WooCommerce\Utilities\FeaturesUtil')) {
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('cart_checkout_blocks', __FILE__, true);
	}
});

/* ---------- helpers ---------- */
function rnc_post($what, $data, $timeout = 10, $blocking = true) {
	$body = wp_json_encode($data);
	$r = wp_remote_post(RNC_SERVER . '/api/woo/' . $what . '/' . RNC_SITE, array(
		'timeout' => $timeout, 'blocking' => $blocking,
		'headers' => array('Content-Type' => 'application/json', 'X-REENLO-Signature' => base64_encode(hash_hmac('sha256', $body, RNC_SECRET, true)), 'X-REENLO-Plugin' => RNC_VER),
		'body' => $body,
	));
	if (!$blocking) return null;
	if (is_wp_error($r)) { update_option('rnc_last_error', current_time('mysql') . ' — ' . $what . ': ' . $r->get_error_message(), false); return null; }
	$code = (int) wp_remote_retrieve_response_code($r);
	if ($code >= 300) update_option('rnc_last_error', current_time('mysql') . ' — ' . $what . ': HTTP ' . $code . ' ' . substr(wp_strip_all_tags(wp_remote_retrieve_body($r)), 0, 120), false);
	return json_decode(wp_remote_retrieve_body($r), true);
}
function rnc_ip() {
	foreach (array('HTTP_CF_CONNECTING_IP', 'HTTP_X_REAL_IP', 'HTTP_X_FORWARDED_FOR', 'REMOTE_ADDR') as $k) {
		if (!empty($_SERVER[$k])) { $v = trim(explode(',', wp_unslash($_SERVER[$k]))[0]); if (filter_var($v, FILTER_VALIDATE_IP)) return $v; }
	}
	return '';
}
function rnc_phone($p) {
	$d = preg_replace('/\D/', '', (string) $p);
	if (strpos($d, '880') === 0) $d = substr($d, 2); elseif (strpos($d, '88') === 0) $d = substr($d, 2);
	if (strlen($d) === 10 && $d[0] === '1') $d = '0' . $d;
	return $d;
}
function rnc_cookie($k) { return isset($_COOKIE[$k]) ? sanitize_text_field(wp_unslash($_COOKIE[$k])) : ''; }
function rnc_cart_items() {
	$out = array();
	if (!function_exists('WC')) return $out;
	if (null === WC()->cart && function_exists('wc_load_cart')) wc_load_cart();
	if (!WC()->cart) return $out;
	foreach (WC()->cart->get_cart() as $it) {
		$p = isset($it['data']) ? $it['data'] : null;
		$out[] = array('product_id' => (int) $it['product_id'], 'variation_id' => (int) $it['variation_id'], 'sku' => $p ? $p->get_sku() : '', 'name' => $p ? $p->get_name() : '', 'qty' => (int) $it['quantity'], 'price' => $p ? (float) $p->get_price() : 0);
	}
	return $out;
}

/* ---------- REENLO order statuses ---------- */
function rnc_statuses() { return array('wc-confirmed' => 'Confirmed', 'wc-ready-to-ship' => 'Ready to ship', 'wc-shipped' => 'Shipped', 'wc-delivered' => 'Delivered', 'wc-partial' => 'Partial delivered', 'wc-returned' => 'Returned'); }
add_filter('woocommerce_register_shop_order_post_statuses', function ($s) {
	foreach (rnc_statuses() as $k => $l) {
		$s[$k] = array('label' => $l, 'public' => false, 'exclude_from_search' => false, 'show_in_admin_all_list' => true, 'show_in_admin_status_list' => true,
			/* translators: %s: number of orders */
			'label_count' => _n_noop($l . ' <span class="count">(%s)</span>', $l . ' <span class="count">(%s)</span>'));
	}
	return $s;
});
add_filter('wc_order_statuses', function ($s) {
	$n = array();
	foreach ($s as $k => $v) { $n[$k] = $v; if ('wc-processing' === $k) foreach (rnc_statuses() as $a => $b) $n[$a] = $b; }
	foreach (rnc_statuses() as $a => $b) if (!isset($n[$a])) $n[$a] = $b;
	return $n;
});
add_filter('woocommerce_order_is_paid_statuses', function ($s) { return array_merge($s, array('confirmed', 'ready-to-ship', 'shipped')); });
add_filter('woocommerce_reports_order_statuses', function ($s) { return is_array($s) ? array_merge($s, array('confirmed', 'ready-to-ship', 'shipped')) : $s; });

/* ---------- order protection at checkout ---------- */
/* popup messages — one per reason, editable in WooCommerce → REENLO Connect */
function rnc_reasons() {
	return array(
		'phone'  => array('Same number ordered again', 'আপনার অর্ডার আমরা পেয়েছি', 'আপনি কিছুক্ষণ আগে এই নম্বর থেকে অর্ডার করেছেন। নতুন করে অর্ডার করতে চাইলে {hotline} নম্বরে কল করুন।'),
		'sku'    => array('Same product ordered again', 'এই পণ্যের অর্ডার আমরা পেয়েছি', 'এই পণ্যটি আপনি কিছুক্ষণ আগেই অর্ডার করেছেন। একই পণ্য আবার নিতে চাইলে {hotline} নম্বরে কল করুন।'),
		'dev'    => array('Same device ordered again', 'আপনার অর্ডার আমরা পেয়েছি', 'এই ডিভাইস থেকে কিছুক্ষণ আগে একটি অর্ডার এসেছে। নতুন অর্ডার করতে চাইলে {hotline} নম্বরে কল করুন।'),
		'ip'     => array('Same internet connection (IP) ordered again', 'আপনার অর্ডার আমরা পেয়েছি', 'আপনার ইন্টারনেট সংযোগ থেকে কিছুক্ষণ আগে একটি অর্ডার এসেছে। নতুন অর্ডার করতে চাইলে {hotline} নম্বরে কল করুন।'),
		'bphone' => array('Number is blocked', 'অর্ডার নেওয়া যাচ্ছে না', 'এই নম্বর থেকে অনলাইনে অর্ডার নেওয়া বন্ধ রাখা হয়েছে। অর্ডার করতে {hotline} নম্বরে কল করুন।'),
		'bdev'   => array('Device is blocked', 'অর্ডার নেওয়া যাচ্ছে না', 'এই ডিভাইস থেকে অনলাইনে অর্ডার নেওয়া বন্ধ রাখা হয়েছে। অর্ডার করতে {hotline} নম্বরে কল করুন।'),
		'bip'    => array('Internet connection (IP) is blocked', 'অর্ডার নেওয়া যাচ্ছে না', 'আপনার ইন্টারনেট সংযোগ থেকে অনলাইনে অর্ডার নেওয়া বন্ধ রাখা হয়েছে। অর্ডার করতে {hotline} নম্বরে কল করুন।'),
		'fraud'  => array('Fraud check: too many returned parcels', 'অর্ডার নেওয়া যাচ্ছে না', 'আপনার নম্বরে আগের কিছু পার্সেল গ্রহণ করা হয়নি, তাই অনলাইনে অর্ডার নেওয়া যাচ্ছে না। অর্ডার করতে {hotline} নম্বরে কল করুন।'),
		'other'  => array('Any other reason', 'অর্ডার নেওয়া যাচ্ছে না', ''),
	);
}
function rnc_popset() {
	$s = get_option('rnc_popup', array()); if (!is_array($s)) $s = array();
	$o = array('hotline' => isset($s['hotline']) ? $s['hotline'] : '', 'wa' => isset($s['wa']) ? $s['wa'] : '', 'msg' => array());
	foreach (rnc_reasons() as $k => $r) $o['msg'][$k] = array('t' => isset($s['msg'][$k]['t']) ? $s['msg'][$k]['t'] : $r[1], 'm' => isset($s['msg'][$k]['m']) ? $s['msg'][$k]['m'] : $r[2]);
	return $o;
}
function rnc_hotline() { $s = rnc_popset(); return $s['hotline'] !== '' ? $s['hotline'] : get_option('rnc_hotline', ''); }
function rnc_guard($phone, $name) {
	$ph = rnc_phone($phone);
	if (!preg_match('/^01[3-9]\d{8}$/', $ph)) return '';
	$r = rnc_post('guard', array('phone' => $ph, 'name' => $name, 'ip' => rnc_ip(), 'did' => rnc_cookie('reenlo_did'), 'otp' => rnc_cookie('reenlo_otp'), 'items' => rnc_cart_items()), 12);
	if (!is_array($r) || !empty($r['ok'])) return ''; // REENLO unreachable → never lose an order
	if (!empty($r['otp'])) return '[REENLO_OTP] ' . (isset($r['msg']) ? $r['msg'] : '');
	if (empty($r['block'])) return isset($r['msg']) ? $r['msg'] : '';
	if (!empty($r['hotline']) && get_option('rnc_hotline') !== $r['hotline']) update_option('rnc_hotline', sanitize_text_field($r['hotline']), false);
	$code = isset($r['code']) && array_key_exists($r['code'], rnc_reasons()) ? $r['code'] : 'other';
	$set = rnc_popset(); $m = trim($set['msg'][$code]['m']);
	if ($m === '') $m = isset($r['msg']) ? $r['msg'] : '';
	if ($m === '') $m = $set['msg']['bphone']['m'];
	return '[REENLO_GUARD:' . $code . '] ' . str_replace('{hotline}', rnc_hotline(), $m);
}
add_action('woocommerce_after_checkout_validation', function ($data, $errors) {
	if ($errors->has_errors()) return;
	$m = rnc_guard(isset($data['billing_phone']) ? $data['billing_phone'] : '', trim((isset($data['billing_first_name']) ? $data['billing_first_name'] : '') . ' ' . (isset($data['billing_last_name']) ? $data['billing_last_name'] : '')));
	if ($m) $errors->add('reenlo_guard', $m);
}, 99, 2);
add_action('woocommerce_store_api_checkout_update_order_from_request', function ($order, $request) {
	$m = rnc_guard($order->get_billing_phone() ? $order->get_billing_phone() : $order->get_shipping_phone(), trim($order->get_billing_first_name() . ' ' . $order->get_billing_last_name()));
	if ($m && class_exists('\Automattic\WooCommerce\StoreApi\Exceptions\RouteException')) throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException('reenlo_guard', $m, 400);
}, 99, 2);

/* ---------- instant order push ---------- */
function rnc_order_payload($o) {
	$items = array();
	foreach ($o->get_items() as $it) { $p = $it->get_product(); $items[] = array('product_id' => $it->get_product_id(), 'variation_id' => $it->get_variation_id(), 'name' => $it->get_name(), 'quantity' => $it->get_quantity(), 'total' => $it->get_total(), 'sku' => $p ? $p->get_sku() : ''); }
	$coupons = array(); foreach ($o->get_items('coupon') as $c) $coupons[] = array('code' => $c->get_code());
	$meta = array(); foreach ($o->get_meta_data() as $m) { $d = $m->get_data(); if (is_scalar($d['value'])) $meta[] = array('key' => $d['key'], 'value' => (string) $d['value']); }
	$addr = function ($t) use ($o) { return array('first_name' => $o->{"get_{$t}_first_name"}(), 'last_name' => $o->{"get_{$t}_last_name"}(), 'phone' => 'billing' === $t ? $o->get_billing_phone() : $o->get_shipping_phone(), 'address_1' => $o->{"get_{$t}_address_1"}(), 'address_2' => $o->{"get_{$t}_address_2"}(), 'city' => $o->{"get_{$t}_city"}(), 'state' => $o->{"get_{$t}_state"}()); };
	$dc = $o->get_date_created(); $dp = $o->get_date_paid();
	return array('id' => $o->get_id(), 'number' => (string) $o->get_order_number(), 'status' => $o->get_status(), 'date_created' => $dc ? $dc->date('Y-m-d\TH:i:s') : '', 'date_created_gmt' => $dc ? gmdate('Y-m-d\TH:i:s', $dc->getTimestamp()) : '', 'date_paid' => $dp ? $dp->date('Y-m-d\TH:i:s') : null,
		'total' => $o->get_total(), 'shipping_total' => $o->get_shipping_total(), 'discount_total' => $o->get_discount_total(), 'payment_method' => $o->get_payment_method(), 'customer_note' => $o->get_customer_note(), 'customer_ip_address' => $o->get_customer_ip_address(),
		'billing' => $addr('billing'), 'shipping' => $addr('shipping'), 'line_items' => $items, 'coupon_lines' => $coupons, 'meta_data' => $meta);
}
function rnc_new_order($order_id) {
	$o = wc_get_order($order_id); if (!$o || $o->get_meta('_reenlo_sent')) return;
	foreach (array('reenlo_did' => '_reenlo_did', '_fbp' => '_reenlo_fbp', '_fbc' => '_reenlo_fbc', '_ttp' => '_reenlo_ttp', '_ga' => '_reenlo_ga') as $c => $k) { $v = rnc_cookie($c); if ($v) $o->update_meta_data($k, $v); }
	$o->save();
	rnc_later('push', $order_id);
}
/* send after the page/JSON has gone to the customer — fast for them, reliable for us */
function rnc_later($what, $data) {
	if (empty($GLOBALS['rnc_q'])) { $GLOBALS['rnc_q'] = array(); register_shutdown_function('rnc_flush'); }
	$GLOBALS['rnc_q'][] = array($what, $data);
}
function rnc_flush() {
	if (empty($GLOBALS['rnc_q'])) return;
	ignore_user_abort(true);
	if (function_exists('fastcgi_finish_request')) { @fastcgi_finish_request(); } elseif (function_exists('litespeed_finish_request')) { @litespeed_finish_request(); }
	foreach ($GLOBALS['rnc_q'] as $job) {
		if ('push' === $job[0]) { $o = wc_get_order($job[1]); if (!$o) continue; $r = rnc_post('push', rnc_order_payload($o), 15, true); if (is_array($r) && !empty($r['ok'])) { if (!$o->get_meta('_reenlo_sent')) { $o->update_meta_data('_reenlo_sent', time()); $o->save(); } update_option('rnc_last_push', current_time('mysql') . ' (#' . $o->get_order_number() . ')', false); } }
		else rnc_post($job[0], $job[1], 8, true);
	}
	$GLOBALS['rnc_q'] = array();
}
/* any later status change on the WooCommerce side (e.g. payment completed) is sent too */
add_action('woocommerce_order_status_changed', function ($id, $from, $to) { if (!in_array($to, array('checkout-draft', 'draft'), true) && wc_get_order($id)) rnc_later('push', $id); }, 99, 3);
add_action('woocommerce_new_order', function ($id) { $o = wc_get_order($id); if ($o && !in_array($o->get_status(), array('checkout-draft', 'draft'), true) && !$o->get_meta('_reenlo_sent')) rnc_later('push', $id); }, 99, 1);
add_action('woocommerce_checkout_order_processed', 'rnc_new_order', 99, 1);
add_action('woocommerce_store_api_checkout_order_processed', function ($o) { rnc_new_order(is_object($o) ? $o->get_id() : $o); }, 99, 1);
add_action('woocommerce_thankyou', 'rnc_new_order', 5, 1);

/* ---------- incomplete checkout capture ---------- */
function rnc_inc() {
	$ph = rnc_phone(isset($_POST['phone']) ? wp_unslash($_POST['phone']) : '');
	if (!preg_match('/^01[3-9]\d{8}$/', $ph)) wp_send_json(array('ok' => 0));
	$g = function ($k, $n = 300) { return isset($_POST[$k]) ? mb_substr(sanitize_text_field(wp_unslash($_POST[$k])), 0, $n) : ''; };
	$r = rnc_post('inc', array('phone' => $ph, 'name' => $g('name', 80), 'addr' => $g('addr'), 'ip' => rnc_ip(), 'did' => rnc_cookie('reenlo_did'), 'items' => rnc_cart_items(), 'ref' => $g('ref'), 'entry' => $g('entry'), 'us' => $g('us', 60), 'um' => $g('um', 60), 'uc' => $g('uc', 100), 'ut' => $g('ut', 100), 'uct' => $g('uct', 100), 'fbp' => rnc_cookie('_fbp'), 'ua' => isset($_SERVER['HTTP_USER_AGENT']) ? mb_substr(sanitize_text_field(wp_unslash($_SERVER['HTTP_USER_AGENT'])), 0, 200) : ''), 6, true);
	if (is_array($r) && !empty($r['ok'])) update_option('rnc_last_inc', current_time('mysql') . ' (' . $ph . ')', false);
	wp_send_json(array('ok' => is_array($r) && !empty($r['ok']) ? 1 : 0));
}
add_action('wp_ajax_rnc_inc', 'rnc_inc');
add_action('wp_ajax_nopriv_rnc_inc', 'rnc_inc');

/* ---------- front-end: device id, UTM, incomplete capture, OTP box ---------- */
add_action('wp_footer', function () {
	if (is_admin() || (function_exists('is_order_received_page') && is_order_received_page())) return;
	$checkout = true; // works on WooCommerce, CartFlows and landing-page checkouts — capture starts only when a phone field is on the page
	rnc_popup_js();
	?>
<script id="reenlo-connect">(function(){var ck=function(n){var m=document.cookie.match('(?:^|; )'+n+'=([^;]*)');return m?decodeURIComponent(m[1]):''};var sc=function(n,v,s){document.cookie=n+'='+encodeURIComponent(v)+';path=/;max-age='+s+';SameSite=Lax'};
if(!ck('reenlo_did')){sc('reenlo_did',(Date.now().toString(36)+Math.random().toString(36).slice(2,12)),31536000)}
try{var u=new URLSearchParams(location.search);if(!sessionStorage.getItem('reenlo_m')){sessionStorage.setItem('reenlo_m',JSON.stringify({ref:document.referrer||'',entry:location.href,us:u.get('utm_source')||'',um:u.get('utm_medium')||'',uc:u.get('utm_campaign')||'',ut:u.get('utm_term')||'',uct:u.get('utm_content')||''}))}}catch(e){}
<?php if ($checkout) : ?>
var AJ=<?php echo wp_json_encode(admin_url('admin-ajax.php')); ?>,last='',t;
var val=function(ids){for(var i=0;i<ids.length;i++){var e=document.getElementById(ids[i])||document.querySelector('[name="'+ids[i]+'"]');if(e&&e.value)return e.value}return ''};
function grab(){var ph=val(['billing_phone','billing-phone','shipping-phone','shipping_phone']).replace(/\D/g,'');if(ph.indexOf('880')===0)ph=ph.slice(2);if(ph.length===10&&ph[0]==='1')ph='0'+ph;if(!/^01[3-9]\d{8}$/.test(ph))return;
var name=(val(['billing_first_name','billing-first_name','shipping-first_name'])+' '+val(['billing_last_name','billing-last_name','shipping-last_name'])).trim();var addr=[val(['billing_address_1','billing-address_1','shipping-address_1']),val(['billing_address_2','billing-address_2']),val(['billing_city','billing-city','shipping-city'])].filter(Boolean).join(', ');
var key=ph+'|'+name+'|'+addr;if(key===last)return;last=key;var m={};try{m=JSON.parse(sessionStorage.getItem('reenlo_m')||'{}')}catch(e){}var f=new FormData();f.append('action','rnc_inc');f.append('phone',ph);f.append('name',name);f.append('addr',addr);for(var k in m)f.append(k,m[k]);fetch(AJ,{method:'POST',body:f,credentials:'same-origin'}).catch(function(){})}
document.addEventListener('input',function(e){if(!e.target||!e.target.name&&!e.target.id)return;clearTimeout(t);t=setTimeout(grab,900)},true);document.addEventListener('change',function(){clearTimeout(t);t=setTimeout(grab,400)},true);document.addEventListener('blur',function(e){if(e.target&&/phone/i.test((e.target.name||'')+(e.target.id||''))){clearTimeout(t);grab()}},true);
var RNCP=<?php $ps = rnc_popset(); $tt = array(); foreach ($ps['msg'] as $k => $v) $tt[$k] = $v['t']; echo wp_json_encode(array('t' => $tt, 'hot' => rnc_hotline(), 'wa' => $ps['wa'])); ?>;
var busy=0;function otpBox(msg){if(busy)return;busy=1;var w=document.createElement('div');w.id='rnc-otp';w.innerHTML='<div style="position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:999999;display:flex;align-items:center;justify-content:center;padding:16px"><div style="background:#fff;border-radius:16px;padding:22px;max-width:360px;width:100%;text-align:center;font-family:inherit"><h3 style="margin:0 0 6px;color:#A60002">নম্বর যাচাই</h3><p style="font-size:14px;color:#444;margin:0 0 14px;line-height:1.5"></p><input id="rnc-code" inputmode="numeric" maxlength="4" autocomplete="one-time-code" style="font-size:28px;letter-spacing:14px;text-align:center;width:100%;padding:10px;border:2px solid #ddd;border-radius:12px;font-weight:800"><div style="display:flex;gap:6px;margin-top:14px"><button type="button" data-x style="flex:1;padding:10px;border-radius:10px;border:1px solid #ccc;background:#fff">বাতিল</button><button type="button" data-ok style="flex:1;padding:10px;border-radius:10px;border:0;background:#A60002;color:#fff;font-weight:700">নিশ্চিত করুন</button></div></div></div>';
w.querySelector('p').textContent=msg;document.body.appendChild(w);var inp=w.querySelector('#rnc-code');setTimeout(function(){inp.focus()},50);var done=function(code){w.remove();busy=0;if(!code)return;sc('reenlo_otp',code,600);var b=document.getElementById('place_order')||document.querySelector('.wc-block-components-checkout-place-order-button');if(b)b.click()};
w.querySelector('[data-x]').onclick=function(){done('')};w.querySelector('[data-ok]').onclick=function(){var v=inp.value.replace(/\D/g,'');if(v.length===4)done(v);else inp.style.borderColor='#dc2626'};inp.oninput=function(){inp.value=inp.value.replace(/\D/g,'').slice(0,4);if(inp.value.length===4)done(inp.value)}}
new MutationObserver(function(){var els=document.querySelectorAll('.woocommerce-error li,.woocommerce-error,.wc-block-components-notice-banner__content,.woocommerce-NoticeGroup li');for(var i=0;i<els.length;i++){var tx=els[i].textContent||'';if(tx.indexOf('[REENLO_OTP]')>-1){var msg=tx.replace('[REENLO_OTP]','').trim();els[i].textContent=msg;sc('reenlo_otp','',0);otpBox(msg);break}var gm=tx.match(/\[REENLO_GUARD:([a-z]*)\]\s*([\s\S]*)/);if(gm){if(els[i].querySelector('li'))continue;var box=els[i].closest('.wc-block-components-notice-banner,.woocommerce-NoticeGroup,.woocommerce-error')||els[i];var gmsg=gm[2].trim();els[i].textContent=gmsg;if(box!==els[i]&&box.querySelectorAll('li').length>1){els[i].remove()}else{box.style.display='none'}if(window.rncPop)window.rncPop(RNCP.t[gm[1]]||RNCP.t.other,gmsg,RNCP.hot,RNCP.wa);break}}}).observe(document.body,{childList:true,subtree:true,characterData:true});
<?php endif; ?>
})();</script>
	<?php
}, 99);

/* ---------- settings page: popup messages ---------- */
add_action('admin_menu', function () { add_submenu_page('woocommerce', 'REENLO Connect', 'REENLO Connect', 'manage_woocommerce', 'reenlo-connect', 'rnc_settings_page'); }, 99);
function rnc_settings_page() {
	if (!current_user_can('manage_woocommerce')) return;
	$saved = false;
	if (isset($_POST['rnc_save']) && check_admin_referer('rnc_popup')) {
		$in = isset($_POST['rnc']) && is_array($_POST['rnc']) ? wp_unslash($_POST['rnc']) : array(); $o = array('hotline' => sanitize_text_field(isset($in['hotline']) ? $in['hotline'] : ''), 'wa' => preg_replace('/[^\d+]/', '', isset($in['wa']) ? $in['wa'] : ''), 'msg' => array());
		foreach (rnc_reasons() as $k => $r) $o['msg'][$k] = array('t' => sanitize_text_field(isset($in['msg'][$k]['t']) ? $in['msg'][$k]['t'] : ''), 'm' => sanitize_textarea_field(isset($in['msg'][$k]['m']) ? $in['msg'][$k]['m'] : ''));
		update_option('rnc_popup', $o, false); $saved = true;
	}
	if (isset($_POST['rnc_reset']) && check_admin_referer('rnc_popup')) { delete_option('rnc_popup'); $saved = true; }
	$set = rnc_popset(); $hot = get_option('rnc_hotline', '');
	echo '<div class="wrap"><h1>REENLO Connect — order protection popup</h1>';
	if ($saved) echo '<div class="notice notice-success"><p>Saved. Customers see the new messages straight away.</p></div>';
	echo '<p style="max-width:820px">When REENLO stops a checkout (repeat order or something blocked), the customer sees a popup with the message for that reason, a call button and — if you add a number — a WhatsApp button. Write <code>{hotline}</code> anywhere in a message to show your hotline. A message left empty uses the message from the REENLO admin (Order Protection page).</p>';
	echo '<form method="post">'; wp_nonce_field('rnc_popup');
	echo '<table class="form-table"><tr><th>Hotline</th><td><input name="rnc[hotline]" class="regular-text" value="' . esc_attr($set['hotline']) . '" placeholder="' . esc_attr($hot ? $hot . ' (from REENLO admin)' : '01XXXXXXXXX') . '"><p class="description">Used for {hotline} and the call button. Leave empty to use the REENLO admin hotline' . ($hot ? ' (' . esc_html($hot) . ')' : '') . '.</p></td></tr>';
	echo '<tr><th>WhatsApp number</th><td><input name="rnc[wa]" class="regular-text" value="' . esc_attr($set['wa']) . '" placeholder="8801XXXXXXXXX"><p class="description">Leave empty to hide the WhatsApp button.</p></td></tr></table>';
	echo '<h2>Messages by reason</h2><table class="widefat striped" style="max-width:1100px"><thead><tr><th style="width:210px">Reason</th><th>Popup title</th><th>Message</th><th style="width:90px"></th></tr></thead><tbody>';
	foreach (rnc_reasons() as $k => $r) {
		echo '<tr><td><b>' . esc_html($r[0]) . '</b></td><td><input name="rnc[msg][' . esc_attr($k) . '][t]" style="width:100%" value="' . esc_attr($set['msg'][$k]['t']) . '"></td><td><textarea name="rnc[msg][' . esc_attr($k) . '][m]" rows="3" style="width:100%" placeholder="' . esc_attr('other' === $k ? 'Empty = the message from the REENLO admin' : '') . '">' . esc_textarea($set['msg'][$k]['m']) . '</textarea></td><td><button type="button" class="button rnc-prev" data-k="' . esc_attr($k) . '">Preview</button></td></tr>';
	}
	echo '</tbody></table><p><button class="button button-primary" name="rnc_save" value="1">Save messages</button> <button class="button" name="rnc_reset" value="1" onclick="return confirm(\'Put all messages back to the default text?\')">Reset to default</button></p></form></div>';
	rnc_popup_js(true);
	echo '<script>document.addEventListener("click",function(e){var b=e.target.closest(".rnc-prev");if(!b)return;var tr=b.closest("tr");var h=document.querySelector("[name=\'rnc[hotline]\']").value||' . wp_json_encode($hot) . ';var w=document.querySelector("[name=\'rnc[wa]\']").value;rncPop(tr.querySelector("input").value,(tr.querySelector("textarea").value||"(REENLO admin message)").split("{hotline}").join(h),h,w)});</script>';
}
add_filter('plugin_action_links_' . plugin_basename(__FILE__), function ($l) { array_unshift($l, '<a href="' . esc_url(admin_url('admin.php?page=reenlo-connect')) . '">Popup messages</a>'); return $l; });

/* popup used on the checkout (and for previews in the settings page) */
function rnc_popup_js($admin = false) {
	?>
<script id="reenlo-popup">window.rncPop=function(title,msg,hot,wa){var o=document.getElementById('rnc-pop');if(o)o.remove();var w=document.createElement('div');w.id='rnc-pop';var tel=String(hot||'').replace(/[^\d+]/g,'');var wn=String(wa||'').replace(/\D/g,'');
w.innerHTML='<div style="position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:999999;display:flex;align-items:center;justify-content:center;padding:16px" data-bg><div role="dialog" aria-modal="true" style="background:#fff;border-radius:18px;padding:24px 20px 18px;max-width:380px;width:100%;text-align:center;font-family:inherit;box-shadow:0 20px 50px rgba(0,0,0,.25)"><div style="width:56px;height:56px;border-radius:50%;background:#fdf2f2;color:#A60002;display:flex;align-items:center;justify-content:center;margin:0 auto 10px;font-size:28px;font-weight:800">!</div><h3 style="margin:0 0 8px;color:#A60002;font-size:19px;line-height:1.35"></h3><p style="font-size:15px;color:#333;margin:0 0 16px;line-height:1.6;white-space:pre-line"></p><div style="display:flex;flex-direction:column;gap:8px">'+(tel?'<a data-call style="display:block;padding:12px;border-radius:12px;background:#A60002;color:#fff;font-weight:700;text-decoration:none;font-size:15px">📞 কল করুন — '+tel.replace(/</g,'')+'</a>':'')+(wn?'<a data-wa target="_blank" rel="noopener" style="display:block;padding:12px;border-radius:12px;background:#16a34a;color:#fff;font-weight:700;text-decoration:none;font-size:15px">WhatsApp-এ মেসেজ দিন</a>':'')+'<button type="button" data-x style="padding:11px;border-radius:12px;border:1px solid #ddd;background:#fff;font-size:15px;cursor:pointer;color:#333">ঠিক আছে</button></div><div style="margin-top:10px;font-size:11px;color:#999;letter-spacing:.5px">REENLO · Carry Your Confidence</div></div></div>';
w.querySelector('h3').textContent=title||'অর্ডার নেওয়া যাচ্ছে না';w.querySelector('p').textContent=msg||'';var c=w.querySelector('[data-call]');if(c)c.href='tel:'+tel;var a=w.querySelector('[data-wa]');if(a)a.href='https://wa.me/'+wn;
var close=function(){w.remove();document.removeEventListener('keydown',k)};var k=function(e){if(e.key==='Escape')close()};document.addEventListener('keydown',k);w.querySelector('[data-x]').onclick=close;w.querySelector('[data-bg]').onclick=function(e){if(e.target===this)close()};document.body.appendChild(w);w.querySelector('[data-x]').focus()};</script>
	<?php
}

/* ---------- hello on activation + daily ---------- */
function rnc_ping_now() { delete_option('rnc_last_error'); $r = rnc_post('ping', array('ver' => RNC_VER, 'url' => home_url(), 'wc' => defined('WC_VERSION') ? WC_VERSION : ''), 15); update_option('rnc_ping_ok', is_array($r) && !empty($r['ok']) ? current_time('mysql') : '', false); return $r; }
register_activation_hook(__FILE__, 'rnc_ping_now');
add_action('admin_notices', function () {
	$scr = function_exists('get_current_screen') ? get_current_screen() : null; if (!$scr || 'plugins' !== $scr->id || !current_user_can('manage_woocommerce')) return;
	if (isset($_GET['rnc_test']) && check_admin_referer('rnc_test')) rnc_ping_now();
	$ok = get_option('rnc_ping_ok'); $err = get_option('rnc_last_error'); $url = wp_nonce_url(admin_url('plugins.php?rnc_test=1'), 'rnc_test');
	echo '<div class="notice ' . ($ok ? 'notice-success' : 'notice-error') . '"><p><b>REENLO Connect ' . esc_html(RNC_VER) . ':</b> ' . ($ok ? '✓ connected to ' . esc_html(wp_parse_url(RNC_SERVER, PHP_URL_HOST)) . ' (checked ' . esc_html($ok) . ')' : '✕ NOT connected to ' . esc_html(RNC_SERVER)) . ' · last order sent: <b>' . esc_html(get_option('rnc_last_push', '—')) . '</b> · last incomplete sent: <b>' . esc_html(get_option('rnc_last_inc', '—')) . '</b>' . ($err ? '<br>Last problem: <code>' . esc_html($err) . '</code>' : '') . ' · <a href="' . esc_url($url) . '">Test again</a></p></div>';
});
add_action('admin_init', function () { if (get_transient('rnc_ping')) return; set_transient('rnc_ping', 1, DAY_IN_SECONDS); rnc_post('ping', array('ver' => RNC_VER, 'url' => home_url(), 'wc' => defined('WC_VERSION') ? WC_VERSION : ''), 5, false); });
add_filter('plugin_action_links_' . plugin_basename(__FILE__), function ($l) { $l[] = '<span style="color:#16a34a">Connected to ' . esc_html(wp_parse_url(RNC_SERVER, PHP_URL_HOST)) . '</span>'; return $l; });
