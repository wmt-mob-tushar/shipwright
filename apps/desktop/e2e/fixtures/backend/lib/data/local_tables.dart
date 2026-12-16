import 'package:drift/drift.dart';

/// Offline cache of the garden.
class CachedPlants extends Table {
  TextColumn get id => text()();
  TextColumn get nickname => text().nullable()();
  IntColumn get waterEveryDays => integer().withDefault(const Constant(7))();
  DateTimeColumn get syncedAt => dateTime().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

class CareLogs extends Table {
  IntColumn get id => integer().autoIncrement()();
  TextColumn get plantId => text().references(CachedPlants, #id)();
  TextColumn get kind => text().withLength(min: 1, max: 20)();
}
