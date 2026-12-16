import 'package:supabase_flutter/supabase_flutter.dart';

class GardenRepository {
  GardenRepository(this._db);
  final SupabaseClient _db;

  Future<List<Map<String, dynamic>>> plants() => _db.from('plants').select('*, photos(*)').order('saved_at');

  Future<void> rename(String id, String nickname) => _db.from('plants').update({'nickname': nickname}).eq('id', id);
}
