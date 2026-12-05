<?php
/**
 * Plugin Name: REENLO Connect
 * Description: Connects this WooCommerce store to the REENLO admin: instant order sync, REENLO order statuses, order protection (duplicate / block / fake-order shield / OTP) and incomplete-checkout capture.
 * Version: 1.0.2
 * Author: REENLO
 * Requires Plugins: woocommerce
 * WC requires at least: 6.0
 */
if (!defined('ABSPATH')) exit;
define('RNC_VER', '1.0.2');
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
function rnc_statuses() { return array('wc-confirmed' => 'Confirmed', 'wc-ready-to-ship' => 'Ready to ship', 'wc-shipped' => 'Shipped', 'wc-returned' => 'Returned'); }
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
function rnc_guard($phone, $name) {
	$ph = rnc_phone($phone);
	if (!preg_match('/^01[3-9]\d{8}$/', $ph)) return '';
	$r = rnc_post('guard', array('phone' => $ph, 'name' => $name, 'ip' => rnc_ip(), 'did' => rnc_cookie('reenlo_did'), 'otp' => rnc_cookie('reenlo_otp'), 'items' => rnc_cart_items()), 12);
	if (!is_array($r) || !empty($r['ok'])) return ''; // REENLO unreachable → never lose an order
	if (!empty($r['otp'])) return '[REENLO_OTP] ' . (isset($r['msg']) ? $r['msg'] : '');
	return isset($r['msg']) ? $r['msg'] : '';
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
var busy=0;function otpBox(msg){if(busy)return;busy=1;var w=document.createElement('div');w.id='rnc-otp';w.innerHTML='<div style="position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:999999;display:flex;align-items:center;justify-content:center;padding:16px"><div style="background:#fff;border-radius:16px;padding:22px;max-width:360px;width:100%;text-align:center;font-family:inherit"><h3 style="margin:0 0 6px;color:#A60002">নম্বর যাচাই</h3><p style="font-size:14px;color:#444;margin:0 0 14px;line-height:1.5"></p><input id="rnc-code" inputmode="numeric" maxlength="4" autocomplete="one-time-code" style="font-size:28px;letter-spacing:14px;text-align:center;width:100%;padding:10px;border:2px solid #ddd;border-radius:12px;font-weight:800"><div style="display:flex;gap:6px;margin-top:14px"><button type="button" data-x style="flex:1;padding:10px;border-radius:10px;border:1px solid #ccc;background:#fff">বাতিল</button><button type="button" data-ok style="flex:1;padding:10px;border-radius:10px;border:0;background:#A60002;color:#fff;font-weight:700">নিশ্চিত করুন</button></div></div></div>';
w.querySelector('p').textContent=msg;document.body.appendChild(w);var inp=w.querySelector('#rnc-code');setTimeout(function(){inp.focus()},50);var done=function(code){w.remove();busy=0;if(!code)return;sc('reenlo_otp',code,600);var b=document.getElementById('place_order')||document.querySelector('.wc-block-components-checkout-place-order-button');if(b)b.click()};
w.querySelector('[data-x]').onclick=function(){done('')};w.querySelector('[data-ok]').onclick=function(){var v=inp.value.replace(/\D/g,'');if(v.length===4)done(v);else inp.style.borderColor='#dc2626'};inp.oninput=function(){inp.value=inp.value.replace(/\D/g,'').slice(0,4);if(inp.value.length===4)done(inp.value)}}
new MutationObserver(function(){var els=document.querySelectorAll('.woocommerce-error li,.woocommerce-error,.wc-block-components-notice-banner__content,.woocommerce-NoticeGroup li');for(var i=0;i<els.length;i++){var tx=els[i].textContent||'';if(tx.indexOf('[REENLO_OTP]')>-1){var msg=tx.replace('[REENLO_OTP]','').trim();els[i].textContent=msg;sc('reenlo_otp','',0);otpBox(msg);break}}}).observe(document.body,{childList:true,subtree:true,characterData:true});
<?php endif; ?>
})();</script>
	<?php
}, 99);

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
