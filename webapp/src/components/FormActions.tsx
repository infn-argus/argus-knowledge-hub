/** A form's Save, always in reach: at the end of the form, and held at the bottom edge of the page while its fields go
 *  by above it. The page's own padding is taken off, or the fields would show again below the bar. */
export function FormActions({ children }: { children: React.ReactNode }) {
  return (
    <div data-form-actions=""
         className="flex flex-wrap items-center gap-3 border-t border-slate-200 bg-white py-3 sm:sticky sm:-bottom-4 sm:z-10 sm:shadow-[0_-6px_8px_-6px_rgba(15,23,42,0.18)] lg:-bottom-6">
      {children}
    </div>
  );
}
