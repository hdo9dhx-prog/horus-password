import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

type Entry = {
  id: string;
  title: string;
  username: string;
  password: string;
  createdAt: number;
};
type Tab = 'generate' | 'vault';
type CharsetOptions = { upper: boolean; lower: boolean; numbers: boolean; symbols: boolean };

const INDEX_KEY = 'horus_v1_index';
const ENTRY_PREFIX = 'horus_v1_entry_';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const NUMBERS = '23456789';
const SYMBOLS = '!@#$%&*+-=?_';
const palette = {
  bg: '#0B1020', panel: '#131B2E', panelRaised: '#1A2540', line: '#263451',
  gold: '#E4B85E', goldDark: '#332A20', text: '#F3F5FA', muted: '#9AA8BF',
  green: '#79D5B3', red: '#FF7B82', blue: '#82B5FF',
};

function randomIndex(bytes: Uint8Array, cursor: { value: number }, max: number): number {
  const limit = 256 - (256 % max);
  while (cursor.value < bytes.length) {
    const byte = bytes[cursor.value++];
    if (byte < limit) return byte % max;
  }
  throw new Error('Random byte buffer exhausted');
}

async function makePassword(length: number, options: CharsetOptions): Promise<string> {
  const groups = [
    options.upper ? UPPER : '', options.lower ? LOWER : '',
    options.numbers ? NUMBERS : '', options.symbols ? SYMBOLS : '',
  ].filter(Boolean);
  if (groups.length === 0) throw new Error('اختار نوع واحد على الأقل من الأحرف.');
  if (length < groups.length) throw new Error('طول كلمة المرور أقصر من أنواع الأحرف المختارة.');
  const all = groups.join('');
  const bytes = await Crypto.getRandomBytesAsync(512);
  const cursor = { value: 0 };
  const result = groups.map((group) => group[randomIndex(bytes, cursor, group.length)]);
  while (result.length < length) result.push(all[randomIndex(bytes, cursor, all.length)]);
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomIndex(bytes, cursor, i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result.join('');
}

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function loadVault(): Promise<Entry[]> {
  const rawIds = await SecureStore.getItemAsync(INDEX_KEY);
  const ids: string[] = rawIds ? JSON.parse(rawIds) : [];
  const records = await Promise.all(ids.map(async (id) => {
    const raw = await SecureStore.getItemAsync(`${ENTRY_PREFIX}${id}`);
    if (!raw) return null;
    try { return JSON.parse(raw) as Entry; } catch { return null; }
  }));
  return records.filter((item): item is Entry => item !== null).sort((a, b) => b.createdAt - a.createdAt);
}

async function saveEntry(entry: Entry): Promise<void> {
  const rawIds = await SecureStore.getItemAsync(INDEX_KEY);
  const ids: string[] = rawIds ? JSON.parse(rawIds) : [];
  await SecureStore.setItemAsync(`${ENTRY_PREFIX}${entry.id}`, JSON.stringify(entry));
  await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify([entry.id, ...ids]));
}

async function deleteEntry(id: string): Promise<void> {
  const rawIds = await SecureStore.getItemAsync(INDEX_KEY);
  const ids: string[] = rawIds ? JSON.parse(rawIds) : [];
  await SecureStore.deleteItemAsync(`${ENTRY_PREFIX}${id}`);
  await SecureStore.setItemAsync(INDEX_KEY, JSON.stringify(ids.filter((item) => item !== id)));
}

function Button({ title, onPress, variant = 'primary', disabled = false }: {
  title: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'quiet' | 'danger'; disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.button, styles[`button_${variant}`], disabled && styles.disabled, pressed && !disabled && styles.pressed]}>
      <Text style={[styles.buttonText, variant === 'quiet' && styles.buttonTextQuiet, variant === 'danger' && styles.buttonTextDanger]}>{title}</Text>
    </Pressable>
  );
}

function Toggle({ label, value, onPress }: { label: string; value: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: value }} onPress={onPress}
      style={[styles.toggle, value && styles.toggleOn]}>
      <Text style={[styles.toggleMark, value && styles.toggleMarkOn]}>{value ? '✓' : '+'}</Text>
      <Text style={[styles.toggleLabel, value && styles.toggleLabelOn]}>{label}</Text>
    </Pressable>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>('generate');
  const [options, setOptions] = useState<CharsetOptions>({ upper: true, lower: true, numbers: true, symbols: true });
  const [length, setLength] = useState(24);
  const [password, setPassword] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [search, setSearch] = useState('');
  const [modalVisible, setModalVisible] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [revealed, setRevealed] = useState<string[]>([]);
  const [unlocked, setUnlocked] = useState(false);
  const [biometricsAvailable, setBiometricsAvailable] = useState(false);
  const [busy, setBusy] = useState(true);
  const [toast, setToast] = useState('');
  const appState = useRef(AppState.currentState);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2100);
  }, []);

  const createNewPassword = useCallback(async () => {
    try {
      setPassword(await makePassword(length, options));
    } catch (error) {
      Alert.alert('تعذر التوليد', error instanceof Error ? error.message : 'جرّب مرة ثانية.');
    }
  }, [length, options]);

  const unlock = useCallback(async (allowWithoutBiometrics = false) => {
    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      const available = hasHardware && enrolled;
      setBiometricsAvailable(available);
      if (available && !allowWithoutBiometrics) {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage: 'افتح خزنة Horus Password',
          cancelLabel: 'إلغاء',
          fallbackLabel: 'استخدم قفل الجهاز',
        });
        if (!result.success) return false;
      }
      const data = await loadVault();
      setEntries(data);
      setUnlocked(true);
      return true;
    } catch {
      Alert.alert('تعذر فتح الخزنة', 'ما قدرنا نقرأ التخزين الآمن. أعد تشغيل التطبيق وجرب مرة ثانية.');
      return false;
    }
  }, []);

  useEffect(() => { void createNewPassword(); }, [createNewPassword]);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const ok = await unlock();
      if (!ok) {
        const hasHardware = await LocalAuthentication.hasHardwareAsync().catch(() => false);
        const enrolled = await LocalAuthentication.isEnrolledAsync().catch(() => false);
        setBiometricsAvailable(hasHardware && enrolled);
      }
      if (mounted) setBusy(false);
    })();
    return () => { mounted = false; };
  }, [unlock]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (appState.current?.match(/active/) && nextState.match(/inactive|background/)) setUnlocked(false);
      if (nextState === 'active' && !busy && !unlocked) void unlock();
      appState.current = nextState;
    });
    return () => subscription.remove();
  }, [busy, unlocked, unlock]);

  const filteredEntries = useMemo(() => entries.filter((entry) =>
    `${entry.title} ${entry.username}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())), [entries, search]);

  const copyPassword = async (value: string) => {
    await Clipboard.setStringAsync(value);
    showToast('اننسخت كلمة المرور');
  };

  const addCurrentPassword = async () => {
    const title = newTitle.trim();
    if (!title) { Alert.alert('اكتب اسم الحساب', 'مثلاً: البريد الإلكتروني أو اسم الموقع.'); return; }
    try {
      const entry: Entry = { id: makeId(), title, username: newUsername.trim(), password, createdAt: Date.now() };
      await saveEntry(entry);
      setEntries((current) => [entry, ...current]);
      setNewTitle(''); setNewUsername(''); setModalVisible(false);
      showToast('انحفظت بالخزنة على الجهاز');
    } catch {
      Alert.alert('ما انحفظت', 'تعذر الكتابة في التخزين الآمن. تأكد من مساحة الجهاز ثم حاول مرة ثانية.');
    }
  };

  const removeEntry = (entry: Entry) => Alert.alert('حذف كلمة المرور؟', `راح تنحذف بيانات «${entry.title}» من هذا الجهاز.`, [
    { text: 'إلغاء', style: 'cancel' },
    { text: 'حذف', style: 'destructive', onPress: async () => {
      try { await deleteEntry(entry.id); setEntries((current) => current.filter((item) => item.id !== entry.id)); showToast('انحذفت'); }
      catch { Alert.alert('تعذر الحذف', 'حاول مرة ثانية.'); }
    } },
  ]);

  const toggleOption = (key: keyof CharsetOptions) => setOptions((current) => ({ ...current, [key]: !current[key] }));
  const charsetSize = (options.upper ? UPPER.length : 0) + (options.lower ? LOWER.length : 0) + (options.numbers ? NUMBERS.length : 0) + (options.symbols ? SYMBOLS.length : 0);
  const entropyBits = charsetSize > 0 ? length * Math.log2(charsetSize) : 0;
  const strength = entropyBits >= 120 ? 'قوية جداً' : entropyBits >= 85 ? 'قوية' : entropyBits >= 55 ? 'متوسطة' : 'ضعيفة';
  const strengthColor = entropyBits >= 85 ? palette.green : entropyBits >= 55 ? palette.gold : palette.red;

  if (busy || !unlocked) {
    return (
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="light-content" />
        <View style={styles.lockScreen}>
          <View style={styles.brandIcon}><Text style={styles.brandIconText}>ح</Text></View>
          <Text style={styles.brand}>Horus Password</Text>
          <Text style={styles.subtitle}>{busy ? 'نجهّز خزنتك المحلية...' : 'الخزنة مقفلة لحمايتك'}</Text>
          {busy ? <ActivityIndicator color={palette.gold} style={{ marginTop: 26 }} /> : <>
            <Text style={styles.lockHint}>{biometricsAvailable ? 'استخدم بصمة أو قفل الجهاز للمتابعة.' : 'تخزين كلمات المرور مشفّر على هذا الجهاز.'}</Text>
            <Button title={biometricsAvailable ? 'فتح بالبصمة / قفل الجهاز' : 'فتح الخزنة'} onPress={() => void unlock(!biometricsAvailable)} />
          </>}
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" />
      <View style={styles.page}>
        <View style={styles.header}>
          <View style={styles.headerBrand}>
            <View style={styles.smallBrandIcon}><Text style={styles.smallBrandIconText}>ح</Text></View>
            <View><Text style={styles.brand}>Horus Password</Text><Text style={styles.headerSub}>خزنتك الخاصة على جهازك</Text></View>
          </View>
          <View style={styles.localBadge}><View style={styles.dot} /><Text style={styles.localBadgeText}>محلي</Text></View>
        </View>

        <View style={styles.tabs}>
          <Pressable onPress={() => setTab('generate')} style={[styles.tab, tab === 'generate' && styles.tabActive]}>
            <Text style={[styles.tabText, tab === 'generate' && styles.tabTextActive]}>إنشاء كلمة</Text>
          </Pressable>
          <Pressable onPress={() => setTab('vault')} style={[styles.tab, tab === 'vault' && styles.tabActive]}>
            <Text style={[styles.tabText, tab === 'vault' && styles.tabTextActive]}>خزنتي {entries.length > 0 ? `(${entries.length})` : ''}</Text>
          </Pressable>
        </View>

        {tab === 'generate' ? (
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.intro}><Text style={styles.eyebrow}>مولّد آمن</Text><Text style={styles.heading}>أنشئ كلمة مرور{ '\n' }يصعب تخمينها</Text><Text style={styles.bodyText}>تتولد عشوائياً على جهازك، وما تنرسل لأي مكان.</Text></View>
            <View style={styles.passwordCard}>
              <View style={styles.passwordCardTop}><Text style={styles.cardLabel}>كلمة المرور المقترحة</Text><View style={styles.strength}><View style={[styles.strengthDot, { backgroundColor: strengthColor }]} /><Text style={[styles.strengthText, { color: strengthColor }]}>{strength}</Text></View></View>
              <Text selectable style={styles.passwordText} numberOfLines={2}>{password || 'اضغط توليد'}</Text>
              <View style={styles.cardRule} />
              <View style={styles.passwordActions}>
                <Pressable onPress={() => void copyPassword(password)} style={styles.actionItem}><Text style={styles.actionIcon}>⧉</Text><Text style={styles.actionLabel}>نسخ</Text></Pressable>
                <Pressable onPress={() => setModalVisible(true)} style={styles.actionItem}><Text style={styles.actionIcon}>＋</Text><Text style={styles.actionLabel}>حفظ</Text></Pressable>
                <Pressable onPress={() => void createNewPassword()} style={styles.actionItem}><Text style={styles.actionIcon}>↻</Text><Text style={styles.actionLabel}>توليد غيرها</Text></Pressable>
              </View>
            </View>
            <View style={styles.settingsCard}>
              <View style={styles.settingTitleRow}><Text style={styles.sectionTitle}>إعدادات التوليد</Text><Text style={styles.lengthValue}>{length} حرف</Text></View>
              <View style={styles.lengthRow}>
                <Pressable accessibilityLabel="تقليل الطول" onPress={() => setLength((n) => Math.max(8, n - 1))} style={styles.stepper}><Text style={styles.stepperText}>−</Text></Pressable>
                <View style={styles.lengthTrack}><View style={[styles.lengthFill, { width: `${((length - 8) / 56) * 100}%` }]} /></View>
                <Pressable accessibilityLabel="زيادة الطول" onPress={() => setLength((n) => Math.min(64, n + 1))} style={styles.stepper}><Text style={styles.stepperText}>+</Text></Pressable>
              </View>
              <Text style={styles.helperText}>الطول من 8 إلى 64 حرفاً</Text>
              <View style={styles.toggleGrid}>
                <Toggle label="حروف كبيرة" value={options.upper} onPress={() => toggleOption('upper')} />
                <Toggle label="حروف صغيرة" value={options.lower} onPress={() => toggleOption('lower')} />
                <Toggle label="أرقام" value={options.numbers} onPress={() => toggleOption('numbers')} />
                <Toggle label="رموز" value={options.symbols} onPress={() => toggleOption('symbols')} />
              </View>
              <Button title="ولّد كلمة مرور قوية" onPress={() => void createNewPassword()} />
            </View>
            <View style={styles.privacyNote}><Text style={styles.privacyMark}>◆</Text><Text style={styles.privacyText}>كلماتك محفوظة على هذا الجهاز فقط. ماكو حساب، ولا مزامنة، ولا خادم.</Text></View>
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.intro}><Text style={styles.eyebrow}>مساحة خاصة</Text><Text style={styles.heading}>خزنتي</Text><Text style={styles.bodyText}>بيانات الدخول محفوظة محلياً في تخزين أندرويد الآمن.</Text></View>
            <View style={styles.searchBox}><Text style={styles.searchIcon}>⌕</Text><TextInput value={search} onChangeText={setSearch} placeholder="ابحث عن حساب..." placeholderTextColor={palette.muted} style={styles.searchInput} /></View>
            {filteredEntries.length === 0 ? (
              <View style={styles.emptyCard}><Text style={styles.emptyIcon}>▣</Text><Text style={styles.emptyTitle}>{entries.length === 0 ? 'الخزنة فارغة حالياً' : 'ما لقينا نتيجة'}</Text><Text style={styles.emptyText}>{entries.length === 0 ? 'ولّد كلمة مرور جديدة واضغط «حفظ» حتى تضيف أول حساب.' : 'جرّب كلمة بحث ثانية.'}</Text>{entries.length === 0 && <Button title="إنشاء كلمة مرور" variant="secondary" onPress={() => setTab('generate')} />}</View>
            ) : filteredEntries.map((entry) => {
              const isVisible = revealed.includes(entry.id);
              return <View key={entry.id} style={styles.entryCard}>
                <View style={styles.entryTop}><View style={styles.entryIcon}><Text style={styles.entryIconText}>{entry.title.slice(0, 1).toUpperCase()}</Text></View><View style={styles.entryHeading}><Text style={styles.entryTitle}>{entry.title}</Text><Text style={styles.entryUsername}>{entry.username || 'بدون اسم مستخدم'}</Text></View><Pressable accessibilityLabel="حذف كلمة المرور" onPress={() => removeEntry(entry)} style={styles.deleteButton}><Text style={styles.deleteText}>×</Text></Pressable></View>
                <View style={styles.entryPasswordRow}><Text selectable style={styles.entryPassword} numberOfLines={1}>{isVisible ? entry.password : '•'.repeat(Math.min(entry.password.length, 22))}</Text><Pressable onPress={() => setRevealed((current) => isVisible ? current.filter((id) => id !== entry.id) : [...current, entry.id])}><Text style={styles.inlineAction}>{isVisible ? 'إخفاء' : 'عرض'}</Text></Pressable><Pressable onPress={() => void copyPassword(entry.password)}><Text style={styles.inlineAction}>نسخ</Text></Pressable></View>
              </View>;
            })}
            <View style={styles.vaultCaution}><Text style={styles.vaultCautionText}>انتبه: حذف التطبيق أو مسح بياناته قد يحذف الخزنة. النسخ الاحتياطي والاستعادة مو متوفرين بهالنسخة.</Text></View>
          </ScrollView>
        )}

        <View style={styles.footer}><Text style={styles.footerText}>Horus Password · نسخة أولية محلية</Text></View>
      </View>

      <Modal visible={modalVisible} transparent animationType="fade" onRequestClose={() => setModalVisible(false)}>
        <KeyboardAvoidingView style={styles.modalShade} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>حفظ في الخزنة</Text>
            <Text style={styles.modalCaption}>أضف بيانات الحساب، وتبقى على هذا الجهاز.</Text>
            <Text style={styles.fieldLabel}>اسم الحساب أو الموقع *</Text>
            <TextInput autoFocus value={newTitle} onChangeText={setNewTitle} placeholder="مثال: البريد الإلكتروني" placeholderTextColor={palette.muted} style={styles.input} />
            <Text style={styles.fieldLabel}>اسم المستخدم (اختياري)</Text>
            <TextInput value={newUsername} onChangeText={setNewUsername} placeholder="البريد أو اسم المستخدم" placeholderTextColor={palette.muted} autoCapitalize="none" style={styles.input} />
            <View style={styles.modalPassword}><Text numberOfLines={1} selectable style={styles.modalPasswordText}>{password}</Text></View>
            <View style={styles.modalButtons}><Button title="إلغاء" variant="secondary" onPress={() => setModalVisible(false)} /><Button title="حفظ" onPress={() => void addCurrentPassword()} /></View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      {toast ? <View pointerEvents="none" style={styles.toast}><Text style={styles.toastText}>{toast}</Text></View> : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg }, page: { flex: 1, backgroundColor: palette.bg },
  header: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerBrand: { flexDirection: 'row', alignItems: 'center', gap: 11 }, smallBrandIcon: { width: 40, height: 40, borderRadius: 14, backgroundColor: palette.goldDark, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#5C4B2E' },
  smallBrandIconText: { color: palette.gold, fontSize: 20, fontWeight: '800' }, brand: { color: palette.text, fontSize: 17, fontWeight: '800', letterSpacing: 0.2 }, headerSub: { color: palette.muted, fontSize: 11, marginTop: 2 },
  localBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#132A2A', borderRadius: 20, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: '#254342' }, dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: palette.green }, localBadgeText: { color: palette.green, fontSize: 11, fontWeight: '700' },
  tabs: { flexDirection: 'row', marginHorizontal: 20, marginBottom: 2, padding: 4, backgroundColor: palette.panel, borderRadius: 14, borderWidth: 1, borderColor: palette.line }, tab: { flex: 1, paddingVertical: 10, borderRadius: 10, alignItems: 'center' }, tabActive: { backgroundColor: palette.panelRaised }, tabText: { color: palette.muted, fontSize: 13, fontWeight: '600' }, tabTextActive: { color: palette.text },
  content: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 24 }, intro: { marginBottom: 16 }, eyebrow: { color: palette.gold, fontSize: 11, fontWeight: '800', letterSpacing: 1, marginBottom: 7 }, heading: { color: palette.text, fontSize: 26, lineHeight: 34, fontWeight: '800' }, bodyText: { color: palette.muted, fontSize: 13, lineHeight: 20, marginTop: 5 },
  passwordCard: { backgroundColor: palette.panel, borderRadius: 18, padding: 17, borderWidth: 1, borderColor: palette.line, marginBottom: 14 }, passwordCardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, cardLabel: { color: palette.muted, fontSize: 12, fontWeight: '600' }, strength: { flexDirection: 'row', alignItems: 'center', gap: 6 }, strengthDot: { width: 6, height: 6, borderRadius: 4 }, strengthText: { fontSize: 11, fontWeight: '700' }, passwordText: { color: palette.text, fontSize: 19, fontWeight: '700', letterSpacing: 1, marginTop: 20, marginBottom: 17, minHeight: 28 }, cardRule: { height: 1, backgroundColor: palette.line }, passwordActions: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 13 }, actionItem: { alignItems: 'center', minWidth: 72 }, actionIcon: { color: palette.gold, fontSize: 21, lineHeight: 25 }, actionLabel: { color: palette.muted, fontSize: 11, marginTop: 4, fontWeight: '600' },
  settingsCard: { backgroundColor: palette.panel, borderRadius: 18, padding: 16, borderWidth: 1, borderColor: palette.line }, settingTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, sectionTitle: { color: palette.text, fontSize: 14, fontWeight: '800' }, lengthValue: { color: palette.gold, fontSize: 12, fontWeight: '700' }, lengthRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 }, stepper: { width: 31, height: 31, borderRadius: 10, backgroundColor: palette.panelRaised, alignItems: 'center', justifyContent: 'center' }, stepperText: { color: palette.text, fontSize: 19, lineHeight: 22 }, lengthTrack: { flex: 1, height: 5, backgroundColor: '#293650', borderRadius: 4, overflow: 'hidden' }, lengthFill: { height: 5, backgroundColor: palette.gold, borderRadius: 4 }, helperText: { color: palette.muted, fontSize: 10, marginTop: 6, textAlign: 'center' },
  toggleGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16, marginBottom: 16 }, toggle: { flexGrow: 1, flexBasis: '46%', minHeight: 40, borderWidth: 1, borderColor: palette.line, borderRadius: 11, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 8 }, toggleOn: { backgroundColor: '#1A2D31', borderColor: '#31504D' }, toggleMark: { width: 18, height: 18, lineHeight: 17, textAlign: 'center', borderRadius: 6, color: palette.muted, backgroundColor: palette.panelRaised, fontSize: 13, fontWeight: '800' }, toggleMarkOn: { color: palette.green, backgroundColor: '#224340' }, toggleLabel: { color: palette.muted, fontSize: 11, fontWeight: '600' }, toggleLabelOn: { color: palette.text },
  button: { minHeight: 43, paddingHorizontal: 15, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flex: 1 }, button_primary: { backgroundColor: palette.gold }, button_secondary: { backgroundColor: palette.panelRaised, borderWidth: 1, borderColor: palette.line }, button_quiet: { backgroundColor: 'transparent' }, button_danger: { backgroundColor: '#3A232D' }, buttonText: { color: '#19150E', fontSize: 13, fontWeight: '800' }, buttonTextQuiet: { color: palette.text }, buttonTextDanger: { color: palette.red }, disabled: { opacity: 0.45 }, pressed: { opacity: 0.82, transform: [{ scale: 0.99 }] },
  privacyNote: { flexDirection: 'row', gap: 9, alignItems: 'center', marginTop: 14, paddingHorizontal: 4 }, privacyMark: { color: palette.green, fontSize: 12 }, privacyText: { flex: 1, color: palette.muted, fontSize: 11, lineHeight: 17 },
  searchBox: { backgroundColor: palette.panel, borderRadius: 13, borderWidth: 1, borderColor: palette.line, minHeight: 46, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 8, marginBottom: 13 }, searchIcon: { color: palette.muted, fontSize: 22 }, searchInput: { flex: 1, color: palette.text, textAlign: 'right', fontSize: 13, paddingVertical: 8 },
  emptyCard: { backgroundColor: palette.panel, borderRadius: 18, borderWidth: 1, borderColor: palette.line, alignItems: 'center', padding: 22, marginTop: 10 }, emptyIcon: { color: palette.gold, fontSize: 32, marginBottom: 10 }, emptyTitle: { color: palette.text, fontSize: 15, fontWeight: '800' }, emptyText: { color: palette.muted, textAlign: 'center', fontSize: 12, lineHeight: 19, marginTop: 7, marginBottom: 16 },
  entryCard: { backgroundColor: palette.panel, borderRadius: 15, borderWidth: 1, borderColor: palette.line, padding: 14, marginBottom: 10 }, entryTop: { flexDirection: 'row', alignItems: 'center', gap: 10 }, entryIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: palette.goldDark, alignItems: 'center', justifyContent: 'center' }, entryIconText: { color: palette.gold, fontSize: 15, fontWeight: '800' }, entryHeading: { flex: 1 }, entryTitle: { color: palette.text, fontSize: 14, fontWeight: '800' }, entryUsername: { color: palette.muted, fontSize: 11, marginTop: 3 }, deleteButton: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }, deleteText: { color: palette.muted, fontSize: 23, lineHeight: 25 }, entryPasswordRow: { borderTopWidth: 1, borderTopColor: palette.line, marginTop: 12, paddingTop: 11, flexDirection: 'row', alignItems: 'center', gap: 13 }, entryPassword: { color: palette.muted, fontSize: 12, flex: 1, letterSpacing: 1 }, inlineAction: { color: palette.blue, fontSize: 11, fontWeight: '700' }, vaultCaution: { backgroundColor: '#302A20', borderRadius: 12, padding: 12, marginTop: 9 }, vaultCautionText: { color: '#DDC48C', fontSize: 11, lineHeight: 17 },
  footer: { paddingVertical: 8, alignItems: 'center', borderTopWidth: 1, borderTopColor: '#1B2438' }, footerText: { color: '#748198', fontSize: 10 },
  modalShade: { flex: 1, backgroundColor: '#000B', justifyContent: 'center', padding: 20 }, modalCard: { backgroundColor: palette.panel, borderRadius: 20, borderWidth: 1, borderColor: palette.line, padding: 20 }, modalTitle: { color: palette.text, fontSize: 19, fontWeight: '800', textAlign: 'right' }, modalCaption: { color: palette.muted, fontSize: 12, textAlign: 'right', marginTop: 6, marginBottom: 17 }, fieldLabel: { color: palette.muted, fontSize: 11, fontWeight: '700', textAlign: 'right', marginTop: 10, marginBottom: 6 }, input: { backgroundColor: '#0F1728', borderWidth: 1, borderColor: palette.line, borderRadius: 11, minHeight: 45, paddingHorizontal: 12, color: palette.text, textAlign: 'right', fontSize: 13 }, modalPassword: { backgroundColor: '#0F1728', padding: 11, borderRadius: 10, marginTop: 14 }, modalPasswordText: { color: palette.green, fontSize: 12, textAlign: 'center', letterSpacing: 0.5 }, modalButtons: { flexDirection: 'row', gap: 10, marginTop: 17 },
  toast: { position: 'absolute', bottom: 48, alignSelf: 'center', backgroundColor: '#EEF1F6', borderRadius: 20, paddingHorizontal: 18, paddingVertical: 10, elevation: 8 }, toastText: { color: '#172033', fontSize: 12, fontWeight: '700' },
  lockScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 }, brandIcon: { width: 66, height: 66, borderRadius: 23, backgroundColor: palette.goldDark, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#5C4B2E', marginBottom: 18 }, brandIconText: { color: palette.gold, fontSize: 31, fontWeight: '800' }, subtitle: { color: palette.muted, fontSize: 13, marginTop: 8 }, lockHint: { color: palette.muted, fontSize: 12, textAlign: 'center', marginTop: 25, marginBottom: 17, lineHeight: 19 },
});
