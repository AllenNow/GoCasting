// 装备系列场景标签（series_id → 标签数组）
// 由 seedGearData 在写入 gear_series 时合并进 scenario 字段
// 标签词表：沙滩远投 / 防波堤 / 矶石 / 置竿 / 竞技
const SCENARIO_MAP = {
  // 渔轮 — 远投专用轮
  shimano_kisu_special_45_reel_cn: ['沙滩远投', '竞技'],
  shimano_aero_technium_mgs_xtd_reel_cn: ['沙滩远投', '防波堤'],
  shimano_aero_technium_mgs_xsd_reel_cn: ['沙滩远投', '防波堤'],
  shimano_fliegen_reel_cn: ['沙滩远投', '防波堤'],
  shimano_power_aero_td_reel_cn: ['沙滩远投', '防波堤'],
  shimano_ultegra_xr_bigpit_xtd_reel_cn: ['沙滩远投', '防波堤'],
  shimano_ultegra_xr_bigpit_xsd_reel_cn: ['沙滩远投', '防波堤'],
  shimano_ultegra_xt_reel_cn: ['沙滩远投', '防波堤'],
  shimano_ultegra_xs_reel_cn: ['沙滩远投', '防波堤'],
  shimano_super_aero_spinjoy_reel_cn: ['沙滩远投', '防波堤'],
  shimano_surf_leader_reel_2025_jdm: ['沙滩远投', '防波堤'],
  shimano_kisu_special_reel_2022_jdm: ['沙滩远投', '竞技'],
  daiwa_castizm_reel_2019_jdm: ['沙滩远投', '防波堤'],
  shimano_activecast_reel_2010_jdm: ['沙滩远投', '防波堤'],
  shimano_activecast_sd_reel_2025_jdm: ['沙滩远投', '置竿'],
  shimano_spin_joy_reel_2015_jdm: ['沙滩远投', '置竿'],
  shimano_aerlex_xsc_reel_cn: ['沙滩远投', '防波堤'],
  shimano_aerlex_xtc_reel_cn: ['沙滩远投', '防波堤'],
  shimano_activecast_reel_cn: ['沙滩远投', '防波堤'],
  shimano_speedmaster_xsd_reel_cn: ['沙滩远投', '置竿'],
  shimano_speedmaster_xtd_reel_cn: ['沙滩远投', '防波堤'],
  shimano_power_aero_xsc_reel_cn: ['沙滩远投', '防波堤'],
  shimano_power_aero_xtc_reel_cn: ['沙滩远投', '防波堤'],
  shimano_bulls_eye_reel_cn: ['沙滩远投', '防波堤'],
  shimano_baitrunner_ci4_xtb_reel_cn: ['沙滩远投', '置竿'],
  shimano_surf_leader_reel_cn: ['沙滩远投', '防波堤'],

  // 渔竿
  shimano_surf_chaser_rod_cn: ['沙滩远投', '防波堤', '矶石'],
  shimano_spinjoy_rod_cn: ['沙滩远投', '防波堤'],
  shimano_surf_leader_rod_cn: ['沙滩远投', '防波堤'],
  shimano_surf_gazer_rod_cn: ['沙滩远投', '防波堤'],
  shimano_surf_lander_tele_rod_cn: ['置竿', '沙滩远投'],
  shimano_surf_lander_joint_rod_cn: ['沙滩远投', '防波堤'],
  shimano_prosurf_rod_cn: ['沙滩远投', '竞技'],
  shimano_pro_select_rod_cn: ['沙滩远投', '竞技'],
  shimano_axelspin_rod_cn: ['沙滩远投', '竞技'],
  shimano_spin_power_rod_cn: ['沙滩远投', '竞技'],
  shimano_kisu_special_rod_cn: ['沙滩远投', '竞技'],
  shimano_kisu_special_strip_rod_cn: ['沙滩远投', '竞技'],
  shimano_surf_lander_rod_2023_jdm: ['沙滩远投', '防波堤'],
  shimano_surf_leader_rod_2024_jdm: ['沙滩远投', '防波堤'],
  shimano_surf_gazer_rod_2022_jdm: ['沙滩远投', '防波堤'],
  shimano_kisu_special_rod_2022_jdm: ['沙滩远投', '竞技'],
  daiwa_castizm_rod_2020_jdm: ['沙滩远投', '防波堤'],
};

module.exports = { SCENARIO_MAP };
