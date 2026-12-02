import React, { useState, useMemo } from 'react';
import {
  FileText,
  Plus,
  Search,
  Edit3,
  Trash2,
  Instagram,
  Facebook,
  ArrowUpRight,
  X,
  CheckCircle2,
  AlertTriangle,
  MessageSquare,
  Tag,
  Copy,
  Check,
  Loader2,
} from 'lucide-react';
import { CaptionTemplateDTO, TemplatePlatformScope } from '../types/workspace';

interface CaptionTemplatesViewProps {
  templates: CaptionTemplateDTO[];
  onCreateTemplate: (payload: {
    title: string;
    category: string;
    caption: string;
    firstComment: string;
    platformScope: TemplatePlatformScope;
    instagramCaptionOverride: string;
    facebookCaptionOverride: string;
  }) => Promise<CaptionTemplateDTO>;
  onUpdateTemplate: (
    templateId: string,
    payload: {
      title: string;
      category: string;
      caption: string;
      firstComment: string;
      platformScope: TemplatePlatformScope;
      instagramCaptionOverride: string;
      facebookCaptionOverride: string;
    }
  ) => Promise<CaptionTemplateDTO>;
  onDeleteTemplate: (templateId: string) => Promise<void>;
  onInsertTemplateIntoEditor: (template: CaptionTemplateDTO) => void;
}

const DEFAULT_CATEGORIES = [
  'All Categories',
  'General',
  'Product Launch',
  'Behind the Scenes',
  'Tutorial / How-To',
  'Engagement / Q&A',
  'Announcement',
];

export const CaptionTemplatesView: React.FC<CaptionTemplatesViewProps> = ({
  templates,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onInsertTemplateIntoEditor,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All Categories');
  const [scopeFilter, setScopeFilter] = useState<'all' | TemplatePlatformScope>('all');

  // Editor modal state
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<CaptionTemplateDTO | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('General');
  const [caption, setCaption] = useState('');
  const [firstComment, setFirstComment] = useState('');
  const [platformScope, setPlatformScope] = useState<TemplatePlatformScope>('both');
  const [instagramCaptionOverride, setInstagramCaptionOverride] = useState('');
  const [facebookCaptionOverride, setFacebookCaptionOverride] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<CaptionTemplateDTO | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Copy feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const categories = useMemo(() => {
    const set = new Set<string>(DEFAULT_CATEGORIES);
    for (const tpl of templates) {
      if (tpl.category.trim()) {
        set.add(tpl.category.trim());
      }
    }
    return Array.from(set);
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (selectedCategory !== 'All Categories' && tpl.category !== selectedCategory) {
        return false;
      }
      if (scopeFilter !== 'all' && tpl.platformScope !== scopeFilter) {
        return false;
      }
      if (q) {
        const matchTitle = tpl.title.toLowerCase().includes(q);
        const matchCaption = tpl.caption.toLowerCase().includes(q);
        const matchCategory = tpl.category.toLowerCase().includes(q);
        return matchTitle || matchCaption || matchCategory;
      }
      return true;
    });
  }, [templates, searchQuery, selectedCategory, scopeFilter]);

  const openCreateModal = () => {
    setEditingTemplate(null);
    setTitle('');
    setCategory('General');
    setCaption('');
    setFirstComment('');
    setPlatformScope('both');
    setInstagramCaptionOverride('');
    setFacebookCaptionOverride('');
    setFormError(null);
    setIsEditorOpen(true);
  };

  const openEditModal = (tpl: CaptionTemplateDTO) => {
    setEditingTemplate(tpl);
    setTitle(tpl.title);
    setCategory(tpl.category || 'General');
    setCaption(tpl.caption);
    setFirstComment(tpl.firstComment || '');
    setPlatformScope(tpl.platformScope);
    setInstagramCaptionOverride(tpl.instagramCaptionOverride || '');
    setFacebookCaptionOverride(tpl.facebookCaptionOverride || '');
    setFormError(null);
    setIsEditorOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('Template title is required.');
      return;
    }
    if (!caption.trim()) {
      setFormError('Caption content is required.');
      return;
    }

    setIsSaving(true);
    setFormError(null);
    try {
      const payload = {
        title: title.trim(),
        category: category.trim() || 'General',
        caption,
        firstComment,
        platformScope,
        instagramCaptionOverride,
        facebookCaptionOverride,
      };
      if (editingTemplate) {
        await onUpdateTemplate(editingTemplate.id, payload);
      } else {
        await onCreateTemplate(payload);
      }
      setIsEditorOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save template');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await onDeleteTemplate(deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete template');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCopyCaption = async (tpl: CaptionTemplateDTO) => {
    try {
      await navigator.clipboard.writeText(tpl.caption);
      setCopiedId(tpl.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === tpl.id ? null : prev));
      }, 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="relative flex flex-col justify-between gap-4 overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-violet-600/[0.07] via-white to-fuchsia-600/[0.05] p-6 dark:border-zinc-800/80 dark:from-violet-500/[0.10] dark:via-[#11131A] dark:to-fuchsia-500/[0.06] sm:flex-row sm:items-end">
        <div>
          <span className="text-xs font-medium text-violet-600 dark:text-violet-400 uppercase tracking-wider">
            Creator Productivity Toolkit
          </span>
          <h1 className="text-2xl sm:text-3xl font-semibold text-zinc-900 dark:text-zinc-100 tracking-tight mt-1">
            Caption Templates
          </h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
            Create reusable caption frameworks, hashtag blocks, and platform-specific variations saved in PostgreSQL.
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 text-white text-sm font-medium shadow-md shadow-violet-600/25 hover:brightness-110 transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          New Template
        </button>
      </div>

      {/* Search & Filter Controls */}
      <div className="bg-white dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-xl p-4 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-zinc-500 dark:text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search templates by title, category, or caption text..."
            className="w-full pl-9 pr-8 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-950/90 border border-zinc-200 dark:border-zinc-800/80 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500/60"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-300 cursor-pointer"
              title="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Category Filter */}
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="px-3 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-950/90 border border-zinc-200 dark:border-zinc-800/80 text-xs font-medium text-zinc-700 dark:text-zinc-200 focus:outline-none focus:border-violet-500/60 cursor-pointer"
          >
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          {/* Platform Scope Filter */}
          <div className="inline-flex items-center p-1 rounded-lg bg-zinc-50 dark:bg-zinc-950/90 border border-zinc-200 dark:border-zinc-800/80">
            {(
              [
                { id: 'all', label: 'All Platforms' },
                { id: 'both', label: 'IG + FB' },
                { id: 'instagram', label: 'Instagram' },
                { id: 'facebook', label: 'Facebook' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setScopeFilter(tab.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  scopeFilter === tab.id
                    ? 'bg-white dark:bg-zinc-900 text-white dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Templates Grid */}
      {filteredTemplates.length === 0 ? (
        <div className="bg-white dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 rounded-xl p-12 text-center">
          <div className="w-12 h-12 rounded-xl bg-zinc-100 dark:bg-zinc-800/60 border border-zinc-300 dark:border-zinc-700/50 flex items-center justify-center mx-auto mb-3 text-zinc-500 dark:text-zinc-400">
            <FileText className="w-6 h-6 text-violet-600 dark:text-violet-400" />
          </div>
          <h3 className="text-base font-semibold text-zinc-700 dark:text-zinc-200">
            {templates.length === 0 ? 'No caption templates yet' : 'No matching templates'}
          </h3>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 max-w-md mx-auto mt-1 mb-5">
            {templates.length === 0
              ? 'Save your structured hooks, calls to action, first comments, and platform-specific variations to insert into new posts in one click.'
              : 'Try clearing your search query or switching the category filter.'}
          </p>
          {templates.length === 0 && (
            <button
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Create First Template
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredTemplates.map((tpl) => {
            const hasOverrides =
              Boolean(tpl.instagramCaptionOverride?.trim()) ||
              Boolean(tpl.facebookCaptionOverride?.trim());

            return (
              <div
                key={tpl.id}
                className="bg-white dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800/80 hover:border-zinc-300 dark:hover:border-zinc-700/80 rounded-xl p-5 flex flex-col justify-between transition-all group"
              >
                <div>
                  {/* Top metadata row */}
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/90 border border-zinc-300 dark:border-zinc-700/60 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                          <Tag className="w-3 h-3 text-violet-600 dark:text-violet-400" />
                          {tpl.category || 'General'}
                        </span>

                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-50 dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {(tpl.platformScope === 'both' || tpl.platformScope === 'instagram') && (
                            <Instagram className="w-3 h-3 text-pink-400" />
                          )}
                          {(tpl.platformScope === 'both' || tpl.platformScope === 'facebook') && (
                            <Facebook className="w-3 h-3 text-blue-400" />
                          )}
                          <span>
                            {tpl.platformScope === 'both'
                              ? 'IG & FB'
                              : tpl.platformScope === 'instagram'
                              ? 'Instagram'
                              : 'Facebook'}
                          </span>
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 mt-2 truncate" title={tpl.title}>
                        {tpl.title}
                      </h3>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => handleCopyCaption(tpl)}
                        className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
                        title="Copy caption text"
                      >
                        {copiedId === tpl.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        onClick={() => openEditModal(tpl)}
                        className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
                        title="Edit template"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(tpl);
                        }}
                        className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                        title="Delete template"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Caption Preview Box */}
                  <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200 dark:border-zinc-800/70 mb-3">
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap line-clamp-4 leading-relaxed">
                      {tpl.caption}
                    </p>
                  </div>

                  {/* Indicators for First Comment or Platform Overrides */}
                  <div className="flex flex-wrap items-center gap-2 mb-4 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span className="tabular-nums">{tpl.caption.length} chars</span>
                    {tpl.firstComment?.trim() && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/10 border border-violet-500/20 text-violet-600 dark:text-violet-300">
                        <MessageSquare className="w-3 h-3" />
                        Includes First Comment
                      </span>
                    )}
                    {hasOverrides && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-300">
                        Platform Overrides
                      </span>
                    )}
                  </div>
                </div>

                {/* Footer Action */}
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800/60 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">Updated {tpl.updatedAt}</span>
                  <button
                    onClick={() => onInsertTemplateIntoEditor(tpl)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600/20 hover:bg-violet-600 text-violet-600 dark:text-violet-300 hover:text-white border border-violet-500/30 text-xs font-medium transition-colors cursor-pointer"
                  >
                    <span>Insert in Editor</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Template Modal */}
      {isEditorOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl my-8">
            <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <FileText className="w-5 h-5 text-violet-600 dark:text-violet-400" />
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {editingTemplate ? 'Edit Caption Template' : 'New Caption Template'}
                </h2>
              </div>
              <button
                onClick={() => setIsEditorOpen(false)}
                className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTemplate} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {formError && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 flex items-center gap-2 text-xs text-red-600 dark:text-red-300">
                  <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300 mb-1.5">
                    Template Title <span className="text-red-600 dark:text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g., Weekly Creator Drop Hook"
                    maxLength={120}
                    className="w-full px-3.5 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300 mb-1.5">
                    Category
                  </label>
                  <input
                    type="text"
                    list="template-category-suggestions"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="e.g., Product Launch"
                    maxLength={60}
                    className="w-full px-3.5 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                  />
                  <datalist id="template-category-suggestions">
                    {DEFAULT_CATEGORIES.filter((c) => c !== 'All Categories').map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* Platform Scope */}
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300 mb-1.5">
                  Target Platform Scope
                </label>
                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      { id: 'both', label: 'Instagram & Facebook' },
                      { id: 'instagram', label: 'Instagram Only' },
                      { id: 'facebook', label: 'Facebook Only' },
                    ] as const
                  ).map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setPlatformScope(option.id)}
                      className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                        platformScope === option.id
                          ? 'bg-violet-600/15 border-violet-500/50 text-violet-200'
                          : 'bg-zinc-50 dark:bg-zinc-950 border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Shared Primary Caption */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                    Primary Shared Caption <span className="text-red-600 dark:text-red-400">*</span>
                  </label>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {caption.length} / 2,200 chars
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Write your reusable caption structure, hook, body, and hashtags..."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500 resize-y"
                />
              </div>

              {/* Optional First Comment */}
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300 mb-1.5">
                  Optional First Comment (Hashtag Set / Link Note)
                </label>
                <textarea
                  rows={2}
                  value={firstComment}
                  onChange={(e) => setFirstComment(e.target.value)}
                  placeholder="Optional follow-up first comment..."
                  className="w-full px-3.5 py-2 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500 resize-y"
                />
              </div>

              {/* Platform-Specific Caption Settings */}
              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-800/80 space-y-3">
                <div>
                  <h4 className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                    Platform-Specific Caption Overrides (Optional)
                  </h4>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                    If you insert this template while publishing exclusively to Instagram or Facebook, any override below can tailor the caption for that network.
                  </p>
                </div>

                {(platformScope === 'both' || platformScope === 'instagram') && (
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                      <Instagram className="w-3.5 h-3.5 text-pink-400" />
                      Instagram Caption Override (Optional)
                    </label>
                    <textarea
                      rows={2}
                      value={instagramCaptionOverride}
                      onChange={(e) => setInstagramCaptionOverride(e.target.value)}
                      placeholder="Leave blank to use the primary shared caption on Instagram..."
                      className="w-full px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500 resize-y"
                    />
                  </div>
                )}

                {(platformScope === 'both' || platformScope === 'facebook') && (
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                      <Facebook className="w-3.5 h-3.5 text-blue-400" />
                      Facebook Page Caption Override (Optional)
                    </label>
                    <textarea
                      rows={2}
                      value={facebookCaptionOverride}
                      onChange={(e) => setFacebookCaptionOverride(e.target.value)}
                      placeholder="Leave blank to use the primary shared caption on Facebook..."
                      className="w-full px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500 resize-y"
                    />
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsEditorOpen(false)}
                  className="px-4 py-2 rounded-lg bg-zinc-200 hover:bg-zinc-300 text-zinc-800 dark:bg-zinc-800 dark:hover:bg-zinc-700 dark:text-zinc-200 text-xs font-medium transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  {isSaving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>{editingTemplate ? 'Save Changes' : 'Create Template'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-600 dark:text-red-400">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Delete Caption Template</h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">This removes the template from your workspace.</p>
                </div>
              </div>
              <button
                onClick={() => setDeleteTarget(null)}
                className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-950/90 border border-zinc-200 dark:border-zinc-800/80">
              <p className="text-xs font-medium text-zinc-700 dark:text-zinc-200">{deleteTarget.title}</p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 line-clamp-2">{deleteTarget.caption}</p>
            </div>

            {deleteError && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-300">
                {deleteError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
                className="px-4 py-2 rounded-lg bg-zinc-200 hover:bg-zinc-300 text-zinc-800 dark:bg-zinc-800 dark:hover:bg-zinc-700 dark:text-zinc-200 text-xs font-medium transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Delete Template</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
