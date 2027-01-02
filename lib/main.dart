import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:get/get.dart';

import 'app/routes.dart';
import 'app/theme.dart';
import 'app/bindings.dart';
import 'core/database/reference_db.dart';
import 'core/database/reference_seeder.dart';
import 'core/map/amap_service.dart';
import 'core/notifications/notification_service.dart';
import 'core/settings/locale_provider.dart';
import 'l10n/app_localizations.dart';
import 'l10n/l10n.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await NotificationService.instance.initialize();
  await AMapService.instance.initialize();

  // 参考数据库初始化 — 首次启动时从 JSON 填充数据
  final refDb = ReferenceDatabase();
  await ReferenceSeeder(refDb).seedIfEmpty();
  // 将已初始化的实例注册到 GetX（bindings 中会跳过重复注册）
  Get.put<ReferenceDatabase>(refDb, permanent: true);

  runApp(const SurfCastingApp());
}

class SurfCastingApp extends StatelessWidget {
  const SurfCastingApp({super.key});

  @override
  Widget build(BuildContext context) {
    return GetMaterialApp(
      title: '沙滩远投助手',
      navigatorKey: S.navigatorKey,
      theme: AppTheme.light,
      darkTheme: AppTheme.dark,
      themeMode: ThemeMode.system, // 跟随系统暗色模式
      debugShowCheckedModeBanner: false,
      initialRoute: AppRoutes.gear,
      getPages: AppPages.pages,
      initialBinding: InitialBinding(),
      locale: Get.deviceLocale,
      fallbackLocale: const Locale('en'),
      supportedLocales: supportedLocales,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
    );
  }
}
