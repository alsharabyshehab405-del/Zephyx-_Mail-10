import {check,index,pgTable,text,unique,varchar} from "drizzle-orm/pg-core";
import {sql} from "drizzle-orm";
import {usersTable} from "./users";
import {foldersTable} from "./folders";

export const zephyxContactsTable=pgTable("zephyx_contacts",{
  id:text("id").primaryKey(),
  userId:text("user_id").notNull().references(()=>usersTable.id,{onDelete:"cascade"}),
  name:varchar("name",{length:150}).notNull(),
  email:varchar("email",{length:254}).notNull(),
  phone:varchar("phone",{length:40}).notNull().default(""),
},t=>[unique("zephyx_contact_email").on(t.userId,t.email)]);

export const zephyxFolderParentsTable=pgTable("zephyx_folder_parents",{
  childId:text("child_id").primaryKey().references(()=>foldersTable.id,{onDelete:"cascade"}),
  parentId:text("parent_id").notNull().references(()=>foldersTable.id,{onDelete:"cascade"}),
},t=>[index("zephyx_parent_idx").on(t.parentId),check("zephyx_distinct_parent",sql`${t.childId} <> ${t.parentId}`)]);
