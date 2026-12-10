import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

const api = 'http://10.0.2.2:3000/api'; // Android emulator -> your PC. Use your server URL on real phones.
String? token;

Future<http.Response> call(String m, String path, [Map? body]) {
  final u = Uri.parse('$api$path');
  final h = {'Content-Type': 'application/json', if (token != null) 'Authorization': 'Bearer $token'};
  if (m == 'POST') return http.post(u, headers: h, body: jsonEncode(body ?? {}));
  if (m == 'PUT') return http.put(u, headers: h, body: jsonEncode(body ?? {}));
  return http.get(u, headers: h);
}

Future<void> registerPush() async {
  try {
    await FirebaseMessaging.instance.requestPermission();
    final t = await FirebaseMessaging.instance.getToken();
    if (t != null) await call('PUT', '/me', {'fcm_token': t});
  } catch (_) {} // push is optional: the server falls back to SMS
}

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try { await Firebase.initializeApp(); } catch (_) {}
  token = (await SharedPreferences.getInstance()).getString('token');
  runApp(MaterialApp(
    title: 'Opportunity Alerts',
    theme: ThemeData(colorSchemeSeed: const Color(0xFF0A7C78), useMaterial3: true),
    home: token == null ? const AuthPage() : const FeedPage(),
  ));
}

class AuthPage extends StatefulWidget { const AuthPage({super.key}); @override State<AuthPage> createState() => _AuthState(); }
class _AuthState extends State<AuthPage> {
  final f = {for (var k in ['name', 'login', 'password', 'faculty', 'programme', 'year', 'interests']) k: TextEditingController()};
  bool reg = false; String err = '';

  Future<void> submit() async {
    final v = (String k) => f[k]!.text.trim();
    final isEmail = v('login').contains('@');
    final res = reg
        ? await call('POST', '/auth/register', {'name': v('name'), if (isEmail) 'email': v('login') else 'phone': v('login'), 'password': v('password'),
            'faculty': v('faculty'), 'programme': v('programme'), 'year_of_study': int.tryParse(v('year')), 'interests': v('interests')})
        : await call('POST', '/auth/login', {'login': v('login'), 'password': v('password')});
    final j = jsonDecode(res.body);
    if (res.statusCode != 200) return setState(() => err = j['error']);
    token = j['token'];
    (await SharedPreferences.getInstance()).setString('token', token!);
    registerPush();
    if (mounted) Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => const FeedPage()));
  }

  Widget field(String k, String label, {bool pw = false}) =>
      Padding(padding: const EdgeInsets.only(bottom: 10), child: TextField(controller: f[k], obscureText: pw, decoration: InputDecoration(labelText: label, border: const OutlineInputBorder())));

  @override
  Widget build(BuildContext c) => Scaffold(
        appBar: AppBar(title: Text(reg ? 'Create account' : 'Sign in')),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          if (reg) field('name', 'Full name'),
          field('login', 'Email or phone (+256...)'),
          field('password', 'Password', pw: true),
          if (reg) ...[field('faculty', 'Faculty'), field('programme', 'Programme'), field('year', 'Year of study'), field('interests', 'Interests (scholarship, grant, internship, job)')],
          if (err.isNotEmpty) Text(err, style: const TextStyle(color: Colors.red)),
          FilledButton(onPressed: submit, child: Text(reg ? 'Register' : 'Sign in')),
          TextButton(onPressed: () => setState(() { reg = !reg; err = ''; }), child: Text(reg ? 'I have an account' : 'Create an account')),
        ]),
      );
}

class FeedPage extends StatefulWidget { const FeedPage({super.key}); @override State<FeedPage> createState() => _FeedState(); }
class _FeedState extends State<FeedPage> {
  List items = []; bool offline = false; String q = '';

  @override
  void initState() { super.initState(); load(); registerPush(); }

  Future<void> load() async {
    final p = await SharedPreferences.getInstance();
    try {
      final r = await call('GET', '/feed?q=${Uri.encodeQueryComponent(q)}');
      if (r.statusCode == 401) return logout();
      if (q.isEmpty) p.setString('feed', r.body); // keep the last feed for offline reading
      setState(() { items = jsonDecode(r.body); offline = false; });
    } catch (_) {
      final cached = jsonDecode(p.getString('feed') ?? '[]') as List;
      setState(() { items = q.isEmpty ? cached : cached.where((e) => e['title'].toString().toLowerCase().contains(q.toLowerCase())).toList(); offline = true; });
    }
  }

  Future<void> act(Map e, String a) async { await call('POST', '/feed/${e['id']}/$a'); load(); }
  Future<void> logout() async { (await SharedPreferences.getInstance()).clear(); token = null; if (mounted) Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => const AuthPage())); }

  void settings() => showDialog(context: context, builder: (_) => SimpleDialog(title: const Text('Alert me by'), children: [
        for (final ch in ['push', 'sms'])
          SimpleDialogOption(onPressed: () { call('PUT', '/me', {'alert_channel': ch}); Navigator.pop(context); }, child: Text(ch == 'push' ? 'App notification (SMS if it fails)' : 'SMS only')),
      ]));

  @override
  Widget build(BuildContext c) => Scaffold(
        appBar: AppBar(title: const Text('My opportunities'), actions: [
          IconButton(icon: const Icon(Icons.tune), onPressed: settings),
          IconButton(icon: const Icon(Icons.logout), onPressed: logout),
        ]),
        body: Column(children: [
          Padding(padding: const EdgeInsets.all(8), child: TextField(decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Search', border: OutlineInputBorder()),
              onChanged: (v) { q = v; load(); })),
          if (offline) Container(width: double.infinity, color: Colors.amber.shade100, padding: const EdgeInsets.all(6), child: const Text('Offline: showing your last saved feed')),
          Expanded(child: RefreshIndicator(onRefresh: load, child: items.isEmpty
              ? ListView(children: const [Padding(padding: EdgeInsets.all(32), child: Text('No matched opportunities yet. New ones will appear here and arrive as alerts.'))])
              : ListView.builder(itemCount: items.length, itemBuilder: (_, i) {
                  final e = items[i];
                  return ListTile(
                    title: Text(e['title']),
                    subtitle: Text('${e['organisation'] ?? ''} · ${e['category']} · due ${e['deadline'].toString().substring(0, 10)}${e['status'] == 'Closing Soon' ? ' · closing soon' : ''}'),
                    onTap: () { call('POST', '/feed/${e['id']}/open'); showDialog(context: context, builder: (_) => AlertDialog(title: Text(e['title']), content: Text('${e['description'] ?? ''}\n\n${e['apply_url'] ?? ''}'))); },
                    trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                      IconButton(icon: Icon(e['bookmarked'] == 1 ? Icons.bookmark : Icons.bookmark_border), onPressed: () => act(e, 'bookmark')),
                      IconButton(icon: Icon(e['applied'] == 1 ? Icons.check_circle : Icons.check_circle_outline), onPressed: () => act(e, 'applied')),
                    ]),
                  );
                }))),
        ]),
      );
}
