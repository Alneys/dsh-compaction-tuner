/**
 * dsh-compaction-tuner — Client half.
 *
 * The bundle's only UI: the thresholdRatio and summaryMaxTokens controls on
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
      intro: '为所有预设的 compaction-basic 注入压缩预算；预设显式配置的值永远优先。',
      'form.unavailable': 'Host 未向此客户端提供该配置。',
      'form.readOnly': '当前部署以只读方式存储设置。',
      'form.saveFailed': '保存未被 Host 接受。',
      'form.save': '保存',
      'form.saving': '保存中…',
      'field.label': '阈值比例 thresholdRatio',
      'field.hint':
        '压缩触发点由 dsh-compaction-basic 计算：min(上下文窗口 × 该比例, 窗口 − 模型最大输出 − headroom)，headroom 注入为 8。未显式配置的预设注入此值。范围 [0.5, 0.98]。',
      'field2.label': '摘要最大长度 summaryMaxTokens',
      'field2.hint':
        '压缩摘要的输出上限。默认未配置：实际注入 max(此项, 模型最大输出)，两者皆无时为窗口 × 0.125。留空即清除配置。',
      'field.overridden': '已覆盖',
      'field.reset': '重置',
      'field.invalid': '请输入 0.5 至 0.98 范围内的数字。',
      'field2.invalid': '请输入正整数。',
    };
    const en = {
      intro:
        'Injects compaction budgets into every preset\u2019s compaction-basic; preset-explicit values always win.',
      'form.unavailable': 'The Host is not serving this configuration to the client.',
      'form.readOnly': 'The deployment stores settings read-only.',
      'form.saveFailed': 'The save was not accepted by the Host.',
      'form.save': 'Save',
      'form.saving': 'Saving…',
      'field.label': 'Threshold ratio (thresholdRatio)',
      'field.hint':
        'dsh-compaction-basic computes the trigger point as min(context window × this ratio, window − model maximum output − headroom); headroom is injected as 8. Presets without an explicit value receive it. Range [0.5, 0.98].',
      'field2.label': 'Summary max length (summaryMaxTokens)',
      'field2.hint':
        'Output cap for the compaction summary. Unset by default: the injected cap is max(this, the model maximum output), or context window × 0.125 when neither is set. Leave empty to unset.',
      'field.overridden': 'Overridden',
      'field.reset': 'Reset',
      'field.invalid': 'Enter a number between 0.5 and 0.98.',
      'field2.invalid': 'Enter a positive integer.',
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

    /** The summary-length draft spec: empty clears (the default state), a positive integer stages. */
    const summarySpec = {
      field: 'summaryMaxTokens',
      format: (value) => (typeof value === 'number' ? String(value) : ''),
      parse: (text) => {
        const trimmed = text.trim();
        if (trimmed === '') return { kind: 'clear' };
        const parsed = Number(trimmed);
        if (!Number.isInteger(parsed) || parsed < 1) return undefined;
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
          id: `${fieldId}-summary`,
          label: t('field2.label'),
          hint: t('field2.hint'),
          numeric: true,
          text: state.summary.text,
          overridden: state.summary.overridden,
          invalid: state.summary.invalid,
          overriddenLabel: t('field.overridden'),
          resetLabel: t('field.reset'),
          invalidLabel: t('field2.invalid'),
          disabled,
          onEdit: (text) => {
            props.edit('summaryMaxTokens', text);
          },
          onReset: () => {
            props.resetField('summaryMaxTokens');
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
          const model = new p.SettingsFormModel(scope, [ratioSpec, summarySpec]);
          const store = model.bind(() => ({
            ...model.shell(),
            ratio: model.field('thresholdRatio'),
            summary: model.field('summaryMaxTokens'),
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
