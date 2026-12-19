begin;

select count(*) as blogs_with_legacy_brand_before
from public.blogs as blog
where blog.title ~* 'iconi'
   or blog.meta_description ~* 'iconi'
   or blog.content_md ~* 'iconi'
   or exists (
     select 1
     from unnest(blog.keywords) as keyword_entry(keyword)
     where keyword_entry.keyword ~* 'iconi'
   )
   or exists (
     select 1
     from jsonb_array_elements(blog.faq) as faq_entry
     where (
       jsonb_typeof(faq_entry.value -> 'question') = 'string'
       and faq_entry.value ->> 'question' ~* 'iconi'
     )
     or (
       jsonb_typeof(faq_entry.value -> 'answer') = 'string'
       and faq_entry.value ->> 'answer' ~* 'iconi'
     )
   );

update public.blogs as blog
set title = regexp_replace(blog.title, 'iconi', 'Tejoc', 'gi'),
    meta_description = regexp_replace(blog.meta_description, 'iconi', 'Tejoc', 'gi'),
    content_md = regexp_replace(blog.content_md, 'iconi', 'Tejoc', 'gi'),
    keywords = coalesce(
      (
        select array_agg(regexp_replace(keyword_entry.keyword, 'iconi', 'Tejoc', 'gi') order by keyword_entry.ordinality)
        from unnest(blog.keywords) with ordinality as keyword_entry(keyword, ordinality)
      ),
      '{}'::text[]
    ),
    faq = coalesce(
      (
        select jsonb_agg(
          case
            when jsonb_typeof(faq_entry.value) = 'object' then jsonb_set(
              jsonb_set(
                faq_entry.value,
                '{question}',
                case
                  when jsonb_typeof(faq_entry.value -> 'question') = 'string'
                    then to_jsonb(regexp_replace(faq_entry.value ->> 'question', 'iconi', 'Tejoc', 'gi'))
                  else faq_entry.value -> 'question'
                end,
                false
              ),
              '{answer}',
              case
                when jsonb_typeof(faq_entry.value -> 'answer') = 'string'
                  then to_jsonb(regexp_replace(faq_entry.value ->> 'answer', 'iconi', 'Tejoc', 'gi'))
                else faq_entry.value -> 'answer'
              end,
              false
            )
            else faq_entry.value
          end
          order by faq_entry.ordinality
        )
        from jsonb_array_elements(blog.faq) with ordinality as faq_entry(value, ordinality)
      ),
      '[]'::jsonb
    )
where blog.title ~* 'iconi'
   or blog.meta_description ~* 'iconi'
   or blog.content_md ~* 'iconi'
   or exists (
     select 1
     from unnest(blog.keywords) as keyword_entry(keyword)
     where keyword_entry.keyword ~* 'iconi'
   )
   or exists (
     select 1
     from jsonb_array_elements(blog.faq) as faq_entry
     where (
       jsonb_typeof(faq_entry.value -> 'question') = 'string'
       and faq_entry.value ->> 'question' ~* 'iconi'
     )
     or (
       jsonb_typeof(faq_entry.value -> 'answer') = 'string'
       and faq_entry.value ->> 'answer' ~* 'iconi'
     )
   );

select count(*) as blogs_with_legacy_brand_after
from public.blogs as blog
where blog.title ~* 'iconi'
   or blog.meta_description ~* 'iconi'
   or blog.content_md ~* 'iconi'
   or exists (
     select 1
     from unnest(blog.keywords) as keyword_entry(keyword)
     where keyword_entry.keyword ~* 'iconi'
   )
   or exists (
     select 1
     from jsonb_array_elements(blog.faq) as faq_entry
     where (
       jsonb_typeof(faq_entry.value -> 'question') = 'string'
       and faq_entry.value ->> 'question' ~* 'iconi'
     )
     or (
       jsonb_typeof(faq_entry.value -> 'answer') = 'string'
       and faq_entry.value ->> 'answer' ~* 'iconi'
     )
   );

commit;
