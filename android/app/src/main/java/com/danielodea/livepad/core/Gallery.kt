package com.danielodea.livepad.core

import java.text.Collator

/** The gallery's list: searched, grouped by project, newest first. The rules of web/src/logic/gallery.ts. */
object Gallery {
    data class Group(val project: String?, val designs: List<DesignMeta>)

    /** Every word of the search is somewhere in the title or the project. */
    fun matches(d: DesignMeta, search: String): Boolean {
        val text = "${d.title} ${d.project.orEmpty()}".lowercase()
        return search.lowercase().split(Regex("\\s+")).all { it in text }
    }

    /** Projects in the order of their newest design; what is in the Trash is left out. */
    fun groups(all: List<DesignMeta>, search: String = ""): List<Group> =
        all.filter { it.deletedAt == null && matches(it, search) }.sortedByDescending { it.changedAt }
            .groupBy { it.project }.map { (project, list) -> Group(project, list) }

    /** The Trash, last deleted first. */
    fun trash(all: List<DesignMeta>): List<DesignMeta> = all.filter { it.deletedAt != null }.sortedByDescending { it.deletedAt }

    /** Every project name in use, for "Move to project". */
    fun projects(all: List<DesignMeta>): List<String> =
        all.filter { it.deletedAt == null }.mapNotNull { it.project }.distinct().sortedWith(Collator.getInstance())

    /** Where each design lives is worth a word only when they live in more than one place. */
    fun showsHomes(all: List<DesignMeta>): Boolean {
        val shown = all.filter { it.deletedAt == null }
        val first = shown.firstOrNull() ?: return false
        return shown.any { !(it.home == null && first.home == null) && (it.home == null || first.home == null || !it.home.same(first.home)) }
    }

    /** Deleting several: the open one goes last, or the app would open the next one only to lose it too. */
    fun deleteOrder(ids: Collection<String>, openId: String?): List<String> = ids.sortedBy { it == openId }
}
