"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { SiteHeader } from "../../components/SiteHeader";
import { SiteFooter } from "../../components/SiteFooter";

type Article = { id: string; title: string; slug: string; dek: string | null; heroImage: string | null; gsId: string | null; publishedAt: string | null };

export default function BlogPage() {
  const [items, setItems] = useState<Article[]>([]);
  useEffect(() => { fetch("/api/articles").then((r) => r.ok ? r.json() : []).then(setItems).catch(() => setItems([])); }, []);
  return <main id="main-content" tabIndex={-1} className="min-h-screen bg-[#F2F0EA] text-[#111111]">
    <SiteHeader />
    <section className="mx-auto max-w-6xl px-6 py-14 sm:px-12"><p className="text-xs font-semibold uppercase tracking-widest text-gs-accent-text">Journal</p><h1 className="mt-4 max-w-3xl text-5xl font-bold uppercase leading-none sm:text-7xl">Objects, evidence, and what survives use.</h1></section>
    <section className="mx-auto grid max-w-6xl gap-8 px-6 pb-14 md:grid-cols-2 sm:px-12">{items.length ? items.map((article) => <article key={article.id} className="border border-[#111111] bg-white"><Image src={article.heroImage || "/brand/gearswipe-logo-dark.svg"} alt={article.title} width={1200} height={675} className="aspect-[16/9] w-full object-cover" /><div className="p-6"><p className="text-xs uppercase tracking-widest text-gs-accent-text">{article.gsId || "Editorial"}</p><h2 className="mt-3 text-3xl font-bold uppercase"><Link href={`/blog/${article.slug}`} className="hover:text-gs-accent-text">{article.title}</Link></h2><p className="mt-3 leading-7 text-[#555]">{article.dek}</p></div></article>) : <p className="border border-dashed border-[#777] p-8 text-[#555]">No published articles yet. Operators can prepare the first cited draft in Admin.</p>}</section>
    <SiteFooter />
  </main>;
}
