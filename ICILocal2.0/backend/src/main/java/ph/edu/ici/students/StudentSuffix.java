package ph.edu.ici.students;

import java.util.Locale;

/** One suffix rule for intake and corrections, because the suffix prints on Form 137 and the TOR. V33 uses the same list. */
public final class StudentSuffix {
    private StudentSuffix(){}

    /** The trimmed suffix, or null when it is blank, not a recognised suffix (for example "N/A") or already part of the name. */
    public static String clean(String suffix,String firstName,String lastName){
        if(suffix==null||!suffix.trim().matches("(?i)(jr|sr|ii|iii|iv|v|vi|vii|viii)\\.?"))return null;
        return repeats(suffix,firstName,lastName)?null:suffix.trim();
    }
    /** True when a name already ends with the suffix, so printing both would show it twice. */
    public static boolean repeats(String suffix,String firstName,String lastName){
        String word=lastWord(suffix);return !word.isEmpty()&&(word.equals(lastWord(firstName))||word.equals(lastWord(lastName)));
    }
    private static String lastWord(String value){
        String[] words=(value==null?"":value).toLowerCase(Locale.ROOT).replace(".","").replace(',',' ').trim().split("\\s+");
        return words[words.length-1];
    }
}
