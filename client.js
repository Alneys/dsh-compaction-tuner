/**
 * dsh-compaction-tuner — Client half.
 *
 * The bundle's only UI: the thresholdRatio and headroomTokens controls on
 * its Plugins page. It registers the `plugins.bundle.config` slot (keyed by
 * the bundle package name, which is what the Plugins page reads to show a
 * bundle's configuration section) and renders the shared settings form model
 * over the Host entry `dsh-compaction-tuner`, mirroring
 * dsh-experimental-client-ui-cot-translation's preferences form. Nothing
 * registers any main-surface slot: the composer and conversation UI are
 * untouched.
 *
 * Hand-written plain JS in the `__ModuleLoader__` shape the sibling local
 * bundles use; the settings primitives are required lazily so the factory
 * stays loadable before the Plugins page has pulled them in.
 *
 * @module dsh-compaction-tuner/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-compaction-tuner',
  factory(require) {
    const React = require('react');
    const { createElement: h, useId } = React;

    /** Locale namespace owned by this bundle. */
    const NS = 'compactionTuner';

    const zh = {
      intro:
        '为所有预设的 compaction-basic 注入 thresholdRatio 与 headroomTokens；预设显式配置的值永远优先，其余计算沿用 dsh 原生逻辑。',
      'form.unavailable': 'Host 未向此客户端提供该配置。',
      'form.readOnly': '当前部署以只读方式存储设置。',
      'form.saveFailed': '保存未被 Host 接受。',
      'form.save': '保存',
      'form.saving': '保存中…',
      'field.label': '阈值比例 thresholdRatio',
      'field.hint':
        '压缩触发点由 dsh-compaction-basic 原生公式计算：min(上下文窗口 × 该比例, 窗口 − headroomTokens)。留空即使用默认值 0.9。范围 [0.5, 0.98]。',
      'field2.label': '压力余量 headroomTokens',
      'field2.hint':
        '压力触发器保留的窗口余量，非负整数。留空即使用默认值 32768。注意：dsh 原生默认会让摘要输出上限 maxTokens 跟随已配置的 headroomTokens（预设显式 maxTokens 优先）；设为 0 且预设未显式配置 maxTokens 时该压缩行将加载失败。',
      'field.overridden': '已覆盖',
      'field.reset': '重置',
      'field.invalid': '请输入 0.5 至 0.98 范围内的数字。',
      'field2.invalid': '请输入非负整数。',
    };
    const en = {
      intro:
        'Injects thresholdRatio and headroomTokens into every preset\u2019s compaction-basic; preset-explicit values always win and all remaining arithmetic stays dsh-native.',
      'form.unavailable': 'The Host is not serving this configuration to the client.',
      'form.readOnly': 'The deployment stores settings read-only.',
      'form.saveFailed': 'The save was not accepted by the Host.',
      'form.save': 'Save',
      'form.saving': 'Saving…',
      'field.label': 'Threshold ratio (thresholdRatio)',
      'field.hint':
        'dsh-compaction-basic computes the trigger point natively as min(context window × this ratio, window − headroomTokens). Empty uses the default 0.9. Range [0.5, 0.98].',
      'field2.label': 'Pressure headroom (headroomTokens)',
      'field2.hint':
        'The window share the pressure trigger keeps free; a non-negative integer. Empty uses the default 32768. Note: dsh\u2019s native default makes the summary output cap maxTokens follow a configured headroomTokens (an explicit preset maxTokens wins); with 0 and no explicit preset maxTokens, the compaction row fails to load.',
      'field.overridden': 'Overridden',
      'field.reset': 'Reset',
      'field.invalid': 'Enter a number between 0.5 and 0.98.',
      'field2.invalid': 'Enter a non-negative integer.',
    };

    let primitivesCache = null;
    /**
     * The settings-form primitives, required lazily: the plain specifier
     * resolves to the client build inside the client runtime, and the
     * `/client` subpath is the fallback for runtimes that need it explicitly.
     * @returns the primitives module.
     */
    const getPrimitives = () => {
      if (primitivesCache !== null && typeof primitivesCache.SettingsFormModel === 'function') {
        return primitivesCache;
      }
      for (const specifier of [
        '@deepseek-ai/dsh-client-ui-primitives',
        '@deepseek-ai/dsh-client-ui-primitives/client',
      ]) {
        try {
          const mod = require(specifier);
          if (
            mod !== null &&
            typeof mod === 'object' &&
            typeof mod.SettingsFormModel === 'function' &&
            typeof mod.SettingsForm === 'function' &&
            typeof mod.SettingsValueField === 'function'
          ) {
            primitivesCache = mod;
            return mod;
          }
        } catch {
          // try next specifier
        }
      }
      throw new Error('dsh-compaction-tuner: settings form primitives are unavailable');
    };

    /** The ratio draft spec: empty clears, a number in [0.5, 0.98] stages. */
    const ratioSpec = {
      field: 'thresholdRatio',
      format: (value) => (typeof value === 'number' ? String(value) : ''),
      parse: (text) => {
        const trimmed = text.trim();
        if (trimmed === '') return { kind: 'clear' };
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed) || parsed < 0.5 || parsed > 0.98) return undefined;
        return { kind: 'set', value: parsed };
      },
    };

    /** The headroom draft spec: empty clears (the default state), a non-negative integer stages. */
    const headroomSpec = {
      field: 'headroomTokens',
      format: (value) => (typeof value === 'number' ? String(value) : ''),
      parse: (text) => {
        const trimmed = text.trim();
        if (trimmed === '') return { kind: 'clear' };
        const parsed = Number(trimmed);
        if (!Number.isInteger(parsed) || parsed < 0) return undefined;
        return { kind: 'set', value: parsed };
      },
    };

    /**
     * The bundle's Plugins-page form: two staged numeric fields over the Host
     * entry `dsh-compaction-tuner`, with the shared form chrome around them.
     * @param props - slot props: locale `t`, the bound form store, and the
     *   staged edit/save/discard actions the registration face injects.
     * @returns the settings form.
     */
    function TunerConfigForm(props) {
      const p = getPrimitives();
      const state = props.useTunerForm((value) => value);
      const t = props.t;
      const fieldId = useId();
      const disabled = !state.writable || state.saving;
      return h(
        p.SettingsForm,
        {
          labels: {
            unavailable: t('form.unavailable'),
            readOnly: t('form.readOnly'),
            saveFailed: t('form.saveFailed'),
            save: t('form.save'),
            saving: t('form.saving'),
          },
          state,
          onSave: props.save,
          onDiscard: props.discard,
        },
        h('p', null, t('intro')),
        h(p.SettingsValueField, {
          id: fieldId,
          label: t('field.label'),
          hint: t('field.hint'),
          numeric: true,
          text: state.ratio.text,
          overridden: state.ratio.overridden,
          invalid: state.ratio.invalid,
          overriddenLabel: t('field.overridden'),
          resetLabel: t('field.reset'),
          invalidLabel: t('field.invalid'),
          disabled,
          onEdit: (text) => {
            props.edit('thresholdRatio', text);
          },
          onReset: () => {
            props.resetField('thresholdRatio');
          },
        }),
        h(p.SettingsValueField, {
          id: `${fieldId}-headroom`,
          label: t('field2.label'),
          hint: t('field2.hint'),
          numeric: true,
          text: state.headroom.text,
          overridden: state.headroom.overridden,
          invalid: state.headroom.invalid,
          overriddenLabel: t('field.overridden'),
          resetLabel: t('field.reset'),
          invalidLabel: t('field2.invalid'),
          disabled,
          onEdit: (text) => {
            props.edit('headroomTokens', text);
          },
          onReset: () => {
            props.resetField('headroomTokens');
          },
        }),
      );
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'compaction-tuner: dictionaries');

        let faceCache = null;
        /**
         * Build the registration face once: the staged form model over this
         * bundle's Host entry, its bound snapshot store, and the shared
         * edit/save/discard actions.
         * @returns the face the slot registration injects.
         */
        const buildFace = () => {
          if (faceCache !== null) return faceCache;
          const p = getPrimitives();
          const scope = ctx.configForms.get('dsh-compaction-tuner');
          const model = new p.SettingsFormModel(scope, [ratioSpec, headroomSpec]);
          const store = model.bind(() => ({
            ...model.shell(),
            ratio: model.field('thresholdRatio'),
            headroom: model.field('headroomTokens'),
          }));
          faceCache = { model, face: { hooks: { tunerForm: store }, ...model.actions() } };
          return faceCache.face;
        };

        ctx.effect(
          () =>
            ctx.slots.inject('plugins.bundle.config', () =>
              ctx.slots.register(
                {
                  name: 'plugins.bundle.config',
                  key: 'dsh-compaction-tuner',
                  locale: NS,
                  inject: () => buildFace(),
                },
                TunerConfigForm,
              ),
            ),
          'compaction-tuner: config form',
        );

        ctx.effect(
          () => () => {
            faceCache?.model?.dispose?.();
          },
          'compaction-tuner: form disposal',
        );
      },
    };
  },
});
