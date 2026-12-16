import 'package:supabase_flutter/supabase_flutter.dart';

class ScanService {
  ScanService(this._db);
  final SupabaseClient _db;

  Future<void> save(String key) => _db.from('photos').insert({'object_key': key});
  Future<Map<String, dynamic>> diagnose(int photoId) => _db.from('diagnoses').select().eq('photo_id', photoId).single();
}
